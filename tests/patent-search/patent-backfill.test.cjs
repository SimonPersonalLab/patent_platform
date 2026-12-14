require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
require.extensions[".ts"] = (m, f) =>
  m._compile(
    ts.transpileModule(syncFs.readFileSync(f, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    f,
  );
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { OpenSearchError } = require("../../src/modules/patent-search/server/search/client.ts");
const { backfillPatentTextIndex } = require("../../src/modules/patent-search/server/search/backfill.ts");
const {
  activatePatentTextIndex,
} = require("../../src/modules/patent-search/server/search/activation.ts");
const cfg = () =>
  getPatentSearchConfig({
    OPENSEARCH_URL: "http://localhost:9200",
    OPENSEARCH_TEXT_INDEX: "text_v1",
  });
function fixture(n) {
  const rows = Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
    title: "电池",
    claims: "流道",
    description: "均温",
    updated_at: "v1",
  }));
  const docs = new Map();
  let exists = false;
  const state = { docs, rows, fail: null, aliases: null, aliasActions: null };
  state.pool = {
    options: { host: "fixture", port: 5432, database: "test" },
    query: async (sql, values) => {
      if (sql.includes("source_time"))
        return {
          rows: [
            {
              upper_id: rows.at(-1)?.id,
              expected: String(n),
              source_time: "2026-01-01 00:00:00",
            },
          ],
        };
      if (sql.includes("WITH batch"))
        return {
          rows: values[2]?.includes(" ")
            ? []
            : rows
                .filter((r) => !values[0] || r.id > values[0])
                .slice(0, values[1]),
        };
      if (sql.includes("count(*)")) return { rows: [{ n: String(n) }] };
      throw Error("Unexpected SQL");
    },
  };
  state.request = async (p, body, method) => {
    if (state.fail) await state.fail(p, body);
    if (p === "") return { cluster_uuid: "fixture-cluster" };
    if (p === "text_v1" && method === "PUT") {
      exists = true;
      return { acknowledged: true };
    }
    if (p === "text_v1/_mapping") {
      if (!exists) throw new OpenSearchError(404, "index_not_found_exception");
      return {
        text_v1: {
          mappings: {
            _source: { excludes: ["claims_text", "description_text"] },
          },
        },
      };
    }
    if (p.endsWith("/_count")) return { count: docs.size };
    if (p === "_bulk") {
      const lines = body.trim().split("\n").map(JSON.parse);
      for (let i = 0; i < lines.length; i += 2)
        docs.set(lines[i].index._id, lines[i + 1]);
      return { errors: false };
    }
    if (p === "patents_text/_alias") {
      if (!state.aliases)
        throw new OpenSearchError(404, "index_not_found_exception");
      return state.aliases;
    }
    if (p === "_aliases") {
      state.aliasActions = body.actions;
      return { acknowledged: true };
    }
    if (
      p.endsWith("/_settings") ||
      p.endsWith("/_refresh") ||
      p.endsWith("/_flush")
    )
      return {};
    throw Error("Unexpected request " + p);
  };
  return state;
}
async function withState(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "patent-backfill-test-"));
  try {
    await fn(path.join(dir, "progress.json"));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("回填小批暂停保留游标，续写全量并通过数量核对后才可激活", () =>
  withState(async (stateFile) => {
    const f = fixture(5);
    const config = cfg();
    const first = await backfillPatentTextIndex({
      pool: f.pool,
      config,
      request: f.request,
      stateFile,
      maxDocuments: 2,
    });
    assert.equal(first.stage, "base");
    assert.equal(first.processed, 2);
    assert.equal(f.docs.size, 2);
    await assert.rejects(
      activatePatentTextIndex(first, config, "patents_text", f.request),
      /不能切换/,
    );
    const done = await backfillPatentTextIndex({
      pool: f.pool,
      config,
      request: f.request,
      stateFile,
    });
    assert.equal(done.stage, "complete");
    assert.equal(done.processed, 5);
    assert.equal(done.indexedCount, 5);
    assert.equal(f.docs.size, 5);
    assert.equal(syncFs.existsSync(stateFile + ".lock"), false);
    f.aliases = { old_text_v0: { aliases: { patents_text: {} } } };
    await activatePatentTextIndex(done, config, "patents_text", f.request);
    assert.deepEqual(f.aliasActions, [
      { remove: { index: "old_text_v0", alias: "patents_text" } },
      { add: { index: "text_v1", alias: "patents_text" } },
    ]);
  }));

test("窗口部分成功时不推进游标，重试可安全覆盖已写入文档", () =>
  withState(async (stateFile) => {
    const f = fixture(600);
    const controller = new AbortController();
    f.fail = async (p, body) => {
      if (
        p === "_bulk" &&
        JSON.parse(body.split("\n")[0]).index._id === f.rows[500].id
      ) {
        controller.abort(Error("受控中止"));
        throw Error("受控中止");
      }
    };
    await assert.rejects(
      backfillPatentTextIndex({
        pool: f.pool,
        config: cfg(),
        request: f.request,
        stateFile,
        concurrency: 2,
        signal: controller.signal,
      }),
      /受控中止/,
    );
    const checkpoint = JSON.parse(await fs.readFile(stateFile, "utf8"));
    assert.equal(checkpoint.lastId, null);
    assert.equal(checkpoint.processed, 0);
    assert.equal(f.docs.size, 500);
    f.fail = null;
    const done = await backfillPatentTextIndex({
      pool: f.pool,
      config: cfg(),
      request: f.request,
      stateFile,
      concurrency: 2,
    });
    assert.equal(done.stage, "complete");
    assert.equal(f.docs.size, 600);
    assert.equal(done.processed, 600);
  }));

test("磁盘保护错误会保存进度、释放锁且不发布别名", () =>
  withState(async (stateFile) => {
    const f = fixture(2);
    await assert.rejects(
      backfillPatentTextIndex({
        pool: f.pool,
        config: cfg(),
        request: f.request,
        stateFile,
        checkCapacity: async () => {
          throw Error("容量不足");
        },
      }),
      /容量不足/,
    );
    assert.equal(JSON.parse(await fs.readFile(stateFile, "utf8")).processed, 0);
    assert.equal(f.docs.size, 0);
    assert.equal(f.aliasActions, null);
    assert.equal(syncFs.existsSync(stateFile + ".lock"), false);
  }));

test("重复构建锁及进度目标不一致均不能继续写入", () =>
  withState(async (stateFile) => {
    const f = fixture(2);
    await fs.writeFile(
      stateFile + ".lock",
      JSON.stringify({ pid: process.pid }),
    );
    await assert.rejects(
      backfillPatentTextIndex({
        pool: f.pool,
        config: cfg(),
        request: f.request,
        stateFile,
      }),
      /已有索引/,
    );
    await fs.unlink(stateFile + ".lock");
    await backfillPatentTextIndex({
      pool: f.pool,
      config: cfg(),
      request: f.request,
      stateFile,
      maxDocuments: 1,
    });
    const saved = JSON.parse(await fs.readFile(stateFile, "utf8"));
    saved.sourceFingerprint = "wrong-source";
    await fs.writeFile(stateFile, JSON.stringify(saved));
    await assert.rejects(
      backfillPatentTextIndex({
        pool: f.pool,
        config: cfg(),
        request: f.request,
        stateFile,
      }),
      /不一致/,
    );
    assert.equal(f.docs.size, 1);
  }));
