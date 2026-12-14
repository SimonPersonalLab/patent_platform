import { createHash } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import type { PatentSearchConfig } from "./config";
import {
  createSearchRequest,
  isMissingIndex,
  type SearchRequest,
} from "./client";
import { buildPatentIndexDefinitions, indexPatentBatch } from "./indexing";

export interface BackfillState {
  version: 1;
  clusterUuid: string;
  sourceFingerprint: string;
  index: string;
  stage: "base" | "delta" | "validating" | "complete";
  startedAt: string;
  sourceStartedAt: string;
  expectedAtStart: number;
  upperId: string | null;
  lastId: string | null;
  processed: number;
  deltaProcessed: number;
  deltaPasses: number;
  updatedAt: string;
  completedAt?: string;
  sourceCount?: number;
  indexedCount?: number;
  error?: string;
}

interface Options {
  pool: Pool;
  config: PatentSearchConfig;
  stateFile: string;
  /** 只用于受控联调；返回后可使用同一进度继续，不会标记为完成。 */
  maxDocuments?: number;
  concurrency?: number;
  request?: SearchRequest;
  signal?: AbortSignal;
  checkCapacity?: () => Promise<void>;
  onProgress?: (state: BackfillState) => void;
}

export async function writeBackfillState(file: string, state: BackfillState) {
  await mkdir(path.dirname(file), { recursive: true });
  const pending = `${file}.${process.pid}.pending`;
  try {
    await writeFile(pending, `${JSON.stringify(state, null, 2)}\n`);
    await rename(pending, file);
  } finally {
    await unlink(pending).catch(() => {});
  }
}

async function acquireLock(file: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(file, "wx");
      await handle.writeFile(JSON.stringify({ pid: process.pid }));
      return async () => {
        await handle.close();
        await unlink(file);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const { pid } = JSON.parse(await readFile(file, "utf8"));
      if (!Number.isInteger(pid) || pid < 1)
        throw new Error("索引构建锁无效，请检查构建进程后处理锁文件");
      try {
        process.kill(pid, 0);
      } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code !== "ESRCH") throw probe;
        await unlink(file);
        continue;
      }
      throw new Error(`已有索引构建进程运行（PID ${pid}）`);
    }
  }
  throw new Error("无法取得索引构建锁");
}

const selectColumns = `p.id,p.doc_number,p.kind,p.pub_country,p.title,p.abstract,
  p.claims,p.description,p.app_date,p.pub_date,p.grant_date,p.updated_at,
  (SELECT array_agg(a.name ORDER BY a.name) FROM cnipa.patent_applicant a WHERE a.patent_id=p.id) AS applicants,
  (SELECT array_agg(i.ipc_code ORDER BY i.ipc_code) FROM cnipa.patent_ipc i WHERE i.patent_id=p.id) AS ipc_codes`;

/** 受控全量回填：UUID 游标、有限并发、已确认批次的持久进度；不生成向量。 */
export async function backfillPatentTextIndex(options: Options) {
  const { pool, config, signal } = options;
  const concurrency = Math.max(1, Math.min(4, options.concurrency || 2));
  const request = options.request || createSearchRequest(config, signal);
  const stateFile = path.resolve(options.stateFile);
  await mkdir(path.dirname(stateFile), { recursive: true });
  const release = await acquireLock(`${stateFile}.lock`);
  let state: BackfillState | undefined;
  let prefetched: Promise<Record<string, unknown>[]> | undefined;
  const sourceFingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        pool.options.host,
        pool.options.port,
        pool.options.database,
        "cnipa.patent",
      ]),
    )
    .digest("hex");
  const save = async () => {
    state!.updatedAt = new Date().toISOString();
    await writeBackfillState(stateFile, state!);
    options.onProgress?.({ ...state! });
  };
  const retry = async (rows: Record<string, unknown>[]) => {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await indexPatentBatch(rows, config, request);
      } catch (error) {
        if (attempt >= 3 || signal?.aborted) throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 * 2 ** attempt),
        );
      }
    }
  };
  try {
    const cluster = await request("");
    try {
      state = JSON.parse(await readFile(stateFile, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let mapping;
    try {
      mapping = await request(`${config.textIndex}/_mapping`);
    } catch (error) {
      if (!isMissingIndex(error)) throw error;
      if (state) throw new Error("进度存在但目标索引缺失，不能跳过已记录批次");
      const definition = buildPatentIndexDefinitions(config)[config.textIndex];
      await request(
        config.textIndex,
        {
          ...definition,
          settings: {
            number_of_shards: 1,
            number_of_replicas: 0,
            refresh_interval: "-1",
          },
        },
        "PUT",
      );
      mapping = await request(`${config.textIndex}/_mapping`);
    }
    const names = Object.keys(mapping);
    if (names.length !== 1 || names[0] !== config.textIndex)
      throw new Error("回填必须指定独立物理索引，不能直接写业务别名");
    const target = mapping[config.textIndex] as {
      mappings?: { _source?: { excludes?: string[] } };
    };
    if (
      !["claims_text", "description_text"].every((field) =>
        target.mappings?._source?.excludes?.includes(field),
      )
    )
      throw new Error("目标不是已验证的轻量索引，请使用新的物理索引");
    if (state) {
      if (
        state.version !== 1 ||
        state.clusterUuid !== cluster.cluster_uuid ||
        state.index !== config.textIndex ||
        state.sourceFingerprint !== sourceFingerprint
      )
        throw new Error("进度与数据库或目标集群不一致，不能自动续写");
      if (state.stage === "complete") return state;
    } else {
      const count = await request(`${config.textIndex}/_count`);
      if (count.count !== 0)
        throw new Error("目标索引非空但没有进度，不能确定续写起点");
      const source = (
        await pool.query(`SELECT
        (SELECT id::text FROM cnipa.patent ORDER BY id DESC LIMIT 1) AS upper_id,
        (SELECT count(*)::text FROM cnipa.patent) AS expected,
        to_char(clock_timestamp()::timestamp,'YYYY-MM-DD HH24:MI:SS.US') AS source_time`)
      ).rows[0];
      state = {
        version: 1,
        clusterUuid: String(cluster.cluster_uuid),
        sourceFingerprint,
        index: config.textIndex,
        stage: "base",
        startedAt: new Date().toISOString(),
        sourceStartedAt: source.source_time,
        expectedAtStart: Number(source.expected),
        upperId: source.upper_id,
        lastId: null,
        processed: 0,
        deltaProcessed: 0,
        deltaPasses: 0,
        updatedAt: new Date().toISOString(),
      };
      await save();
    }
    delete state.error;
    await request(
      `${config.textIndex}/_settings`,
      { index: { refresh_interval: "-1" } },
      "PUT",
    );
    const fetchRows = async (after: string | null, limit: number) => {
      signal?.throwIfAborted();
      const delta = state!.stage === "delta";
      return (
        await pool.query<Record<string, unknown>>(
          `WITH batch AS MATERIALIZED (
          SELECT p.id FROM cnipa.patent p
          WHERE ($1::uuid IS NULL OR p.id > $1::uuid)
          ${delta ? "AND (GREATEST(p.updated_at,p.created_at) >= $3::timestamp OR (p.updated_at IS NULL AND p.created_at IS NULL))" : "AND p.id <= $3::uuid"}
          ORDER BY p.id LIMIT $2
        ) SELECT ${selectColumns} FROM batch b JOIN cnipa.patent p ON p.id=b.id ORDER BY p.id`,
          [after, limit, delta ? state!.sourceStartedAt : state!.upperId],
        )
      ).rows;
    };
    let thisRun = 0;
    while (state.stage !== "complete") {
      signal?.throwIfAborted();
      await options.checkCapacity?.();
      if (state.stage === "validating") {
        await request(`${config.textIndex}/_refresh`, {});
        const [source, indexed] = await Promise.all([
          pool.query("SELECT count(*)::text AS n FROM cnipa.patent"),
          request(`${config.textIndex}/_count`),
        ]);
        state.sourceCount = Number(source.rows[0].n);
        state.indexedCount = Number(indexed.count);
        if (state.sourceCount !== state.indexedCount) {
          if (state.deltaPasses >= 3)
            throw new Error(
              `数量不一致：数据库 ${state.sourceCount}，索引 ${state.indexedCount}；保留进度等待核查，未切换检索`,
            );
          state.stage = "delta";
          state.lastId = null;
          await save();
          continue;
        }
        await request(
          `${config.textIndex}/_settings`,
          { index: { refresh_interval: "1s" } },
          "PUT",
        );
        await request(`${config.textIndex}/_flush`, {});
        state.stage = "complete";
        state.completedAt = new Date().toISOString();
        await save();
        break;
      }
      const remaining =
        options.maxDocuments === undefined
          ? Infinity
          : options.maxDocuments - thisRun;
      if (remaining <= 0) return state;
      const size = Math.min(500 * concurrency, remaining);
      const rows = prefetched
        ? await prefetched
        : await fetchRows(state.lastId, size);
      prefetched = undefined;
      if (!rows.length) {
        if (state.stage === "base") {
          state.stage = "delta";
          state.lastId = null;
        } else {
          state.deltaPasses++;
          state.stage = "validating";
        }
        await save();
        continue;
      }
      // 预读仅有一个窗口；失败时等它结束，不遗留后台数据库请求。
      const lastId = String(rows[rows.length - 1].id);
      const nextSize = Math.min(500 * concurrency, remaining - rows.length);
      if (nextSize > 0) {
        prefetched = fetchRows(lastId, nextSize);
        void prefetched.catch(() => {});
      }
      const batches = [];
      for (let i = 0; i < rows.length; i += 500)
        batches.push(retry(rows.slice(i, i + 500)));
      const results = await Promise.allSettled(batches);
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      // 只有窗口中所有写入确认后才推进游标；部分成功可按 _id 安全重试。
      state.lastId = lastId;
      if (state.stage === "base") state.processed += rows.length;
      else state.deltaProcessed += rows.length;
      thisRun += rows.length;
      await save();
    }
    return state;
  } catch (error) {
    if (state) {
      state.error = error instanceof Error ? error.message : "未知错误";
      await save();
    }
    throw error;
  } finally {
    if (prefetched) await prefetched.catch(() => {});
    await release();
  }
}
