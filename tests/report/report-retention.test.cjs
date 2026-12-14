require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(db, memory) {
  const servicePath = require.resolve("../../src/modules/report/server/task-service.ts");
  const serviceRequire = require("node:module").createRequire(servicePath);
  const context = { exports: {}, console, require(name) {
    if (name === "../../../infrastructure/database/mastra-store") return { ensureMastraStore: async () => {}, mastraStore: { db } };
    if (name === "@/infrastructure/ai/memory") return { patentMemory: memory };
    return serviceRequire(name);
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(servicePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

test("清理保留有效租约，消息删除失败保留队列，成功后移除队列", async () => {
  const calls = [], deleted = [];
  const db = { none: async (sql, args) => { calls.push({ sql, args }); }, any: async () => [{ conversation_id: "a" }, { conversation_id: "b" }] };
  const service = load(db, { deleteThread: async id => { deleted.push(id); if (id === "a") throw new Error("临时故障"); } });
  await service.cleanupExpiredReportConversations();
  assert.match(calls[1].sql, /t\.status = 'active' AND t\.lease_until >= NOW\(\)/);
  assert.match(calls[1].sql, /INSERT INTO mastra_agent.report_memory_cleanup/);
  assert.deepEqual(deleted, ["a", "b"]);
  assert.equal(calls.filter(call => call.args?.[0] === "a").length, 0);
  assert.equal(calls.filter(call => call.args?.[0] === "b").length, 1);
});

test("有效用户活动同时续期会话和任务，不使用后台更新时间", async () => {
  const calls = [];
  const db = { none: async sql => calls.push(sql), oneOrNone: async (sql, args) => { calls.push(sql); return { id: args[0] }; } };
  const service = load(db, {});
  assert.equal(await service.touchReportConversation("owner", "conversation"), true);
  assert.match(calls[1], /report_last_activity_at = NOW\(\)/);
  assert.match(calls[1], /INTERVAL '10 days'/);
  assert.match(calls[1], /t\.resource_id = \$2/);
});
