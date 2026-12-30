const { readFileSync } = require("node:fs");
const path = require("node:path");
const { hash, normalize } = require("./samples.cjs");
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stop =
  /^(?:一种|本实用|实用|新型|本发明|发明|所述|上述|本申请|涉及|公开|包括|及其|以及|采用|相关|用于|基于|通过|提出|技术|领域|结构|实现|属于|提供|设置|能够|可以|进行|具有|其中|之间|解决|问题|第一|第二|第三|多个|至少|一个|一种|使用|设备|系统|方法|装置|分别|连接|实施例|固定|安装|使得|提高|有效|得到|根据|应用|方案|进一步|更加|不同|相应|对应|其他|部分|工作|快速|专用|方便|环保|智能化|降低|上下|内的|外的|用途|功能|辅助|产品|多功能|使用者|人员|成品|容易|便于|辅助工具|高度|效率|效果|高效|学生|家用|新式|改进|一体化|自动化|上的|中的|稳定|直接|左右|前后|有利于|之间|信息|精密|一体|设计|配件|工具|加工|包括有|适用|可调|安全|测试|利用|同时|分别|需要|位置|两侧|一端|另一|上方|下方|内部|外部|包括有|单元|部件|组件|模块|方式|完成|从而|驱动|控制|自动|数据|机械|处理|生产|制造|制备|工艺|制作|the|and|of|for)$/iu;
function extract(text) {
  const result = new Map();
  let prev = "";
  function count(word) {
    result.set(word, (result.get(word) || 0) + 1);
  }
  for (const { segment, isWordLike } of segmenter.segment(text.normalize("NFKC"))) {
    if (!isWordLike || !/^(?:\p{Script=Han}{2,10}|[a-zA-Z][a-zA-Z0-9-]{1,15})$/u.test(segment) || stop.test(segment)) {
      prev = "";
      continue;
    }
    const word = normalize(segment);
    count(word);
    if (prev && word.length + prev.length <= 9 && /^[\u4e00-\u9fff]+$/.test(prev + word)) count(prev + word);
    prev = word;
  }
  return result;
}
const distinct = (values) => [...new Set(values)];
function features(s, claims = "") {
  const codes = distinct(
    [s.ipc_codes]
      .flat()
      .filter((x) => typeof x === "string")
      .map((x) => normalize(x).replace(/\(\d{4}\.\d{2}\)$/, ""))
      .filter((x) => /^[A-H]\d\d[A-Z](?:\d{1,4}\/\d{2,6})?$/.test(x)),
  );
  const title = String(s.title || "")
    .replace(/[A-HY]\s*\d{2}\s*[A-Z]\s*\d+\s*\/\s*\d+|CN\d{7,}[A-Z]?\d?/gi, " ")
    .slice(0, 160)
    .trim();
  const heading = extract(title);
  const body = extract([String(s.abstract || "").slice(0, 800), claims.slice(0, 600)].join("。"));
  const ordered = (map) => [...map.keys()].sort((a, b) => map.get(b) - map.get(a) || b.length - a.length);
  const priority = ordered(heading).sort((a, b) => (body.get(b) || 0) - (body.get(a) || 0));
  const focus = priority.find((x) => x.length >= 3 && body.has(x)) || priority.find((x) => body.has(x)) || priority[0];
  const words = distinct([...priority.slice(0, 9), ...ordered(body).slice(0, 9)]);
  const gold = ordered(body)
    .filter((w) => !normalize(title).includes(w) && w.length >= 2 && !w.includes(focus))
    .slice(0, 8);
  return { codes, title, focus, words, gold };
}

async function snapshot(request, index) {
  const stats = await request(index + "/_stats/docs?level=shards");
  const versions = Object.entries(stats.indices || {})
    .sort()
    .map(([name, info]) => {
      const shards = Object.values(info.shards || {}).map((copies) => {
        const shard = copies.find((s) => s.routing?.primary);
        if (!Number.isInteger(shard?.seq_no?.max_seq_no)) throw Error("无法确认索引版本，请核查 OpenSearch 主分片。");
        return shard.seq_no.max_seq_no;
      });
      if (!info.uuid || !shards.length) throw Error("无法核对文本索引版本。");
      return [name, info.uuid, shards];
    });
  const { count } = await request(index + "/_count");
  if (!versions.length || !Number.isSafeInteger(count) || !count) throw Error("索引无可用文献。");
  return { count, version: hash(JSON.stringify([versions, count])) };
}

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
async function sourceColumns(db, claims) {
  const { rows } = await db.query(`SELECT table_name, column_name, udt_name FROM information_schema.columns
    WHERE table_schema='cnipa' AND table_name IN ('patent','patent_ipc')`);
  const names = (table) => rows.filter((r) => r.table_name === table).map((r) => r.column_name);
  const p = names("patent"),
    i = names("patent_ipc");
  if (
    !["id", "title", "abstract"].every((x) => p.includes(x)) ||
    !i.includes("patent_id") ||
    (!i.includes("ipc_code") && !i.includes("code_norm"))
  )
    throw Error("请核查 cnipa.patent 和 cnipa.patent_ipc 的字段与读取权限。");
  for (const row of rows) {
    if (
      ((row.table_name === "patent" && row.column_name === "id") ||
        (row.table_name === "patent_ipc" && row.column_name === "patent_id")) &&
      row.udt_name !== "uuid"
    )
      throw Error("专利表及分类表需使用 UUID 专利编号。");
  }
  const { resolvePatentTextColumns } = await import("../../src/modules/patents/server/repository.ts");
  const field = claims && resolvePatentTextColumns(p, { claims: process.env.CNIPA_PATENT_CLAIMS_COLUMN }).claims;
  return {
    claims: field ? "p." + quote(field) : "NULL::text",
    family: p.includes("family_id") ? "p.family_id::text" : "NULL::text",
    code: i.includes("ipc_code")
      ? i.includes("code_norm")
        ? "COALESCE(NULLIF(trim(i.ipc_code),''), i.code_norm)"
        : "i.ipc_code"
      : "i.code_norm",
  };
}

// 使用两个表的可见行及其事务版本识别新增、删除、原地更新和仅 IPC 改动。
// 单条语句读取同一快照，不在长时间分词或调用模型时持有原始表事务。
async function sourceRevision(db) {
  const {
    rows: [row],
  } = await db.query(`SELECT
    (SELECT json_build_array(count(*),sum(hashtextextended(p.id::text || ':' || p.xmin::text,0))::text)
     FROM cnipa.patent p) patents,
    (SELECT json_build_array(count(*),sum(hashtextextended(i.patent_id::text || ':' || i.xmin::text,0))::text)
     FROM cnipa.patent_ipc i) classifications`);
  if (!row.patents[0] || !row.classifications[0]) throw Error("专利表或分类表为空，请检查 CNIPA_PG_DB。");
  return { count: row.patents[0], version: hash(JSON.stringify(row)) };
}

async function readPage(db, columns, cursor, size) {
  const { patentPlainText } = await import("../../src/modules/patent-search/server/search/indexing.ts");
  const { rows } = await db.query(
    `SELECT p.id AS patent_id,p.title,p.abstract,
      ${columns.claims} AS claims,${columns.family} AS family_id,
      ARRAY(SELECT ${columns.code} AS code FROM cnipa.patent_ipc i WHERE i.patent_id=p.id ORDER BY code) AS ipc_codes
    FROM cnipa.patent p WHERE ($1::uuid IS NULL OR p.id > $1::uuid)
    ORDER BY p.id LIMIT $2`,
    [cursor || null, size],
  );
  return rows.map((r) => ({
    ...r,
    title: patentPlainText(r.title),
    abstract: patentPlainText(r.abstract),
    claims: patentPlainText(r.claims),
  }));
}
async function tx(db, work) {
  await db.query("BEGIN");
  try {
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  }
}
async function prepareSchema(db) {
  await tx(db, async () => {
    await db.query("SELECT pg_advisory_xact_lock(192217,1)");
    if (!(await db.query("SELECT to_regnamespace('recommendation') AS schema")).rows[0].schema)
      await db.query("CREATE SCHEMA recommendation");
    const schema = readFileSync(path.join(__dirname, "association-schema.sql"), "utf8");
    const names = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS recommendation\.([a-z_]+)/g)].map((m) => m[1]);
    const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='recommendation'")).rows.map(
      (r) => r.tablename,
    );
    if (!names.every((name) => tables.includes(name))) await db.query(schema);
  });
}

function buildId(identity) {
  return [
    identity.slice(0, 8),
    identity.slice(8, 12),
    identity.slice(12, 16),
    identity.slice(16, 20),
    identity.slice(20, 32),
  ].join("-");
}
async function openStore(db, identity) {
  await prepareSchema(db);
  const id = buildId(identity);
  const lock = (await db.query("SELECT pg_try_advisory_lock(192217,hashtext($1)) AS acquired", [id])).rows[0];
  if (!lock.acquired) throw Error("同一版本的知识库已有任务在运行。");
  const query = (sql, args = []) => db.query(sql, [id, ...args]);
  const one = async (sql, args) => (await query(sql, args)).rows[0];
  const state = async () => (await one("SELECT state FROM recommendation.build_progress WHERE build_id=$1"))?.state;
  const saveState = (next) =>
    query(
      `INSERT INTO recommendation.build_progress(build_id,state) VALUES($1,$2)
    ON CONFLICT(build_id) DO UPDATE SET state=excluded.state,updated_at=now()`,
      [next],
    );
  const getCase = async (key) =>
    (await one("SELECT payload FROM recommendation.evaluation_cases WHERE build_id=$1 AND case_key=$2", [key]))
      ?.payload;
  const putCase = (key, data) =>
    query(
      `INSERT INTO recommendation.evaluation_cases VALUES($1,$2,$3)
    ON CONFLICT(build_id,case_key) DO NOTHING`,
      [key, data],
    );
  function results(run) {
    return {
      get: async (key) =>
        (
          await one(
            `SELECT payload FROM recommendation.evaluation_results
        WHERE build_id=$1 AND run_id=$2 AND case_key=$3`,
            [run, key],
          )
        )?.payload,
      put: (key, data) =>
        query(
          `INSERT INTO recommendation.evaluation_results(build_id,run_id,case_key,payload)
        VALUES($1,$2,$3,$4) ON CONFLICT(build_id,run_id,case_key)
        DO UPDATE SET payload=excluded.payload,updated_at=now()`,
          [run, key, data],
        ),
    };
  }
  async function addPage(rows, current) {
    const next = { ...current };
    const page = rows.map((s) => {
      if (!s.patent_id || (next.cursor && s.patent_id <= next.cursor)) throw Error("专利编号缺失或游标重复。");
      const { codes, title, focus, words, gold } = features(s, s.claims);
      const family = String(s.family_id || "").trim() || null;
      next.cursor = s.patent_id;
      next.scanned++;
      if (s.claims) next.claims++;
      if (family) next.family++;
      if (!codes.length) next.noIpc++;
      if (!words.length) next.noWords++;
      return {
        patent_id: s.patent_id,
        family_id: family,
        title_key: title ? hash(normalize(title)) : null,
        title,
        focus,
        gold,
        codes,
        words,
        classes: distinct(codes.map((c) => c.slice(0, 3))),
      };
    });
    await tx(db, async () => {
      await saveState(next);
      await query(
        `WITH batch AS (
        SELECT * FROM jsonb_to_recordset($2::jsonb) AS b(patent_id uuid,family_id text,title_key text,
          title text,focus text,gold text[],codes text[],words text[],classes text[])
      ), inserted AS (
        INSERT INTO recommendation.patent_keywords(build_id,patent_id,family_id,title_key,title,focus,gold,codes,words)
        SELECT $1,patent_id,family_id,title_key,title,focus,gold,codes,words FROM batch
      )
      INSERT INTO recommendation.class_pool(build_id,cls,secondary,priority,patent_id)
      SELECT $1,cls,ord>1,hashtextextended(patent_id::text,$3::bigint),patent_id
      FROM batch CROSS JOIN LATERAL unnest(classes) WITH ORDINALITY AS u(cls,ord)`,
        [JSON.stringify(page), current.seed],
      );
    });
    return next;
  }

  async function freeze(current) {
    return tx(db, async () => {
      const existing = await getCase("bank");
      if (existing) return existing;
      const groups = (
        await query(`SELECT cls,count(*)::int n FROM recommendation.class_pool
        WHERE build_id=$1 GROUP BY cls ORDER BY n,cls`)
      ).rows;
      if (!groups.length || current.noWords === current.scanned) throw Error("没有有效分类或技术词，无法建立关联。");
      const rows = [],
        used = new Set(),
        titles = new Set(),
        families = new Set();
      for (const { cls } of groups) {
        let n = 0,
          cursor = null;
        while (n < current.perClass) {
          const candidates = (
            await query(
              `SELECT d.*,p.secondary,p.priority FROM recommendation.class_pool p
            JOIN recommendation.patent_keywords d USING(build_id,patent_id)
            WHERE p.build_id=$1 AND p.cls=$2 AND d.focus IS NOT NULL AND cardinality(d.gold)>0
            AND ($3::boolean IS NULL OR (p.secondary,p.priority,p.patent_id)>($3::boolean,$4::bigint,$5::uuid))
            ORDER BY p.secondary,p.priority,p.patent_id LIMIT 100`,
              [cls, cursor?.secondary, cursor?.priority, cursor?.patent_id],
            )
          ).rows;
          for (const d of candidates) {
            if (used.has(d.focus) || titles.has(d.title_key) || (d.family_id && families.has(d.family_id))) continue;
            used.add(d.focus);
            titles.add(d.title_key);
            if (d.family_id) families.add(d.family_id);
            rows.push({
              cls,
              id: d.patent_id,
              exclude: { id: d.patent_id, patentId: d.patent_id, familyId: d.family_id || undefined },
              input: { keywords: [d.focus], featureText: d.title },
              codes: d.codes,
              gold: d.gold,
            });
            if (++n === current.perClass) break;
          }
          if (candidates.length < 100) break;
          cursor = candidates.at(-1);
        }
      }
      const marked = await query(
        `UPDATE recommendation.patent_keywords SET held=true
        WHERE build_id=$1 AND (title_key=ANY($2::text[]) OR family_id=ANY($3::text[]))`,
        [[...titles], [...families]],
      );
      await query(`INSERT INTO recommendation.keyword_stats(build_id,term,total,training)
        SELECT $1,term,count(*),count(*) FILTER(WHERE NOT held) FROM (
          SELECT unnest(words) term,held FROM recommendation.patent_keywords WHERE build_id=$1
          UNION ALL SELECT '#'||unnest(codes),held FROM recommendation.patent_keywords WHERE build_id=$1
        ) postings GROUP BY term`);
      const bank = { groups, rows, held: marked.rowCount };
      await putCase("bank", bank);
      await saveState({ ...current, ready: true });
      // 使用数据库回读后的字段顺序，保证首次运行和续跑的缓存键一致。
      return getCase("bank");
    });
  }

  // GIN 倒排索引覆盖全量文献。只为被查询的词展开共现，避免保存数十亿个词对。
  function lookup(evaluation = true) {
    const memo = new Map();
    return async (key, kind) => {
      const code = key.startsWith("#"),
        targetCode = kind === "ipc";
      if (code && targetCode) throw Error("请选择 IPC 对应的关键词。");
      const cacheKey = kind + ":" + key;
      if (memo.has(cacheKey)) return memo.get(cacheKey);
      const table = code || targetCode ? "ipc_keyword_stats" : "keyword_relations";
      const cached = await one(
        `SELECT links FROM recommendation.${table}
        WHERE build_id=$1 AND origin=$2 AND evaluation=$3`,
        [key, evaluation],
      );
      let result = cached?.links;
      if (!result) {
        const freq = evaluation ? "training" : "total";
        const pairs = (
          await query(
            `WITH links AS (
          SELECT term,count(*) AS n FROM recommendation.patent_keywords d
          CROSS JOIN LATERAL unnest(d.${targetCode ? "codes" : "words"}) u(term)
          WHERE d.build_id=$1 AND d.${code ? "codes" : "words"} @> ARRAY[$2::text]
            ${evaluation ? "AND NOT d.held" : ""} AND term<>$3
          GROUP BY term HAVING count(*)>=2 ORDER BY n DESC,term LIMIT 40
        ) SELECT l.term,l.n,a.${freq} src,b.${freq} dest FROM links l
          JOIN recommendation.keyword_stats a ON a.build_id=$1 AND a.term=$3
          JOIN recommendation.keyword_stats b ON b.build_id=$1 AND b.term=${targetCode ? "'#'||l.term" : "l.term"}
          ORDER BY l.n DESC,l.term`,
            [code ? key.slice(1) : key, key],
          )
        ).rows;
        result = pairs
          .map(({ term, n, src, dest }) => ({
            term,
            n: Number(n),
            score: ((Number(n) / Math.sqrt(Number(src) * Number(dest))) * Number(n)) / (Number(n) + 3),
          }))
          .sort((a, b) => b.score - a.score);
        await query(
          `INSERT INTO recommendation.${table} VALUES($1,$2,$3,$4::jsonb)
          ON CONFLICT DO NOTHING`,
          [key, evaluation, JSON.stringify(result)],
        );
      }
      if (memo.size > 1000) memo.clear();
      memo.set(cacheKey, result);
      return result;
    };
  }
  return {
    id,
    state,
    addPage,
    freeze,
    lookup,
    results,
    getCase,
    putCase,
    close: () => db.query("SELECT pg_advisory_unlock(192217,hashtext($1))", [id]),
  };
}
async function build({ db, columns, revision, store, identity, seed, perClass, progress = () => {}, pageSize = 300 }) {
  let current = (await store.state()) || {
    identity,
    seed,
    perClass,
    scanned: 0,
    total: revision.count,
    noIpc: 0,
    noWords: 0,
    claims: 0,
    family: 0,
  };
  if (
    current.identity !== identity ||
    current.total !== revision.count ||
    current.perClass !== perClass ||
    current.seed !== seed
  )
    throw Error("断点版本或参数不匹配。");
  if (current.ready) return current;
  while (current.scanned < current.total) {
    const page = await readPage(db, columns, current.cursor, pageSize);
    if (!page.length || current.scanned + page.length > current.total)
      throw Error("专利库发生变化或分页不完整，请重新运行。");
    current = await store.addPage(page, current);
    progress(current);
  }
  if ((await sourceRevision(db)).version !== revision.version)
    throw Error("建库期间原始专利或 IPC 表已变化，请在数据稳定后重新运行。");
  return current;
}
module.exports = { sourceColumns, sourceRevision, readPage, buildId, openStore, build, snapshot, extract, features };
