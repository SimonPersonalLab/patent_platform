require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, dependencies) {
  const context = {
    exports: {},
    process,
    require(name) {
      assert.ok(name in dependencies, `unexpected dependency: ${name}`);
      return dependencies[name];
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
  return context.exports;
}

test("Mastra 首次连接失败后允许重试，并发请求共享同一次初始化", async () => {
  let calls = 0;
  let resolve;
  const { ensureMastraStore } = load(
    "src/infrastructure/database/mastra-store.ts",
    {
      "@mastra/pg": {
        PostgresStore: class {
          init() {
            calls++;
            return calls === 1
              ? Promise.reject(new Error("PG not ready"))
              : new Promise((done) => {
                  resolve = done;
                });
          }
        },
      },
    },
  );
  const failed = await Promise.allSettled([
    ensureMastraStore(),
    ensureMastraStore(),
  ]);
  assert.ok(failed.every((result) => result.status === "rejected"));
  assert.equal(calls, 1);
  const retry = ensureMastraStore();
  assert.equal(ensureMastraStore(), retry);
  assert.equal(calls, 2);
  resolve();
  await retry;
  await ensureMastraStore();
  assert.equal(calls, 2);
});

for (const module of ["conversations", "report"]) {
  test(`${module} 建表失败后重试，成功后复用初始化结果`, async () => {
    let calls = 0;
    const store = {
      ensureMastraStore: async () => {},
      mastraStore: {
        db: {
          none: async () => {
            if (++calls === 1) throw new Error("DDL connection lost");
          },
          one: async () => ({
            id: "task",
            conversation_id: "conversation",
            resource_id: "owner",
            workflow_run_id: "run",
            created_at: new Date(),
            updated_at: new Date(),
          }),
        },
      },
    };
    const dependencies = {
      "node:crypto": require("node:crypto"),
      "../../../infrastructure/database/mastra-store": store,
      "../../../infrastructure/ai/memory": {},
      "../../qa/server/rag/evidence-history": {},
      "../../qa/server/rag/citation-sources": {},
      "../../qa/server/rag/qa-answer": {},
      "../../patents/server/repository": {},
      "../../patent-search/client/history": {},
      "../../patent-search/client/result-history": {},
      "@/modules/patent-search/server/search-strategy/intent": require("@/modules/patent-search/server/search-strategy/intent"),
      "../domain/evaluation-confirmation": require("@/modules/report/domain/evaluation-confirmation"),
    };
    const service = load(
      `src/modules/${module}/server/${module === "report" ? "task-service" : "service"}.ts`,
      dependencies,
    );
    const create =
      module === "report"
        ? () => service.createReportTask("owner", "conversation")
        : () => service.createConversation("owner", "report", "测试");
    const failed = await Promise.allSettled([create(), create()]);
    assert.ok(failed.every((result) => result.status === "rejected"));
    assert.equal(calls, 1);
    await Promise.all([create(), create()]);
    await create();
    assert.equal(calls, 2);
  });
}
