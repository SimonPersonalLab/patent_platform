require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(path, modules, processValue = process) {
  const context = { exports: {}, process: processValue, console, require: (name) => modules[name] || require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

test("仅生产服务启动执行会话回收，构建和开发模式不触碰数据库", async () => {
  for (const [env, expected] of [
    [{ NEXT_RUNTIME: "nodejs", NODE_ENV: "production" }, 1],
    [{ NEXT_RUNTIME: "nodejs", NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }, 0],
    [{ NEXT_RUNTIME: "nodejs", NODE_ENV: "development" }, 0],
    [{ NEXT_RUNTIME: "edge", NODE_ENV: "production" }, 0],
  ]) {
    let calls = 0;
    const module = load("instrumentation.ts", {
      "./src/infrastructure/observability/tracing": { registerTracing: async () => {} },
      "./src/modules/conversations/server/service": { reclaimInterruptedConversations: async () => { calls++; } },
    }, { env });
    await module.register();
    assert.equal(calls, expected);
  }
});

test("回收和心跳使用数据库条件与流身份，限制归属及任务范围", async () => {
  const calls = [];
  const db = {
    none: async (sql) => { calls.push({ sql }); },
    oneOrNone: async (sql, params) => { calls.push({ sql, params }); return { id: "id" }; },
  };
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": { ensureMastraStore: async () => {}, mastraStore: { db } },
    "../../../infrastructure/ai/memory": {},
    "../../qa/server/rag/evidence-history": {},
    "../../qa/server/rag/citation-sources": {},
    "../../qa/server/rag/qa-answer": {},
    "../../patents/server/repository": {},
    "../../patent-search/client/history": {},
    "../../patent-search/client/result-history": {},
  });
  await module.reclaimInterruptedConversations();
  await module.touchConversation("owner", "id", "stream");
  await module.reclaimStaleSearchConversation("owner", "id");
  assert.match(calls[1].sql, /type IN \('qa', 'search'\)/);
  assert.match(calls[2].sql, /resource_id = \$2 AND status = 'active' AND active_stream_id = \$3/);
  assert.deepEqual(Array.from(calls[2].params), ["id", "owner", "stream"]);
  assert.match(calls[3].sql, /updated_at <= NOW\(\) - INTERVAL '90 seconds'/);
  assert.match(calls[3].sql, /pending_approval IS NULL/);
});

test("新检索原子清除待确认策略及旧运行编号，保留结果且不接管活跃检索", async () => {
  const calls = [];
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": { ensureMastraStore: async () => {}, mastraStore: { db: { none: async () => {}, oneOrNone: async (sql, params) => { calls.push({ sql, params }); return { id: "id" }; } } } },
    "../../../infrastructure/ai/memory": {}, "../../qa/server/rag/evidence-history": {},
    "../../qa/server/rag/citation-sources": {}, "../../qa/server/rag/qa-answer": {},
    "../../patents/server/repository": {}, "../../patent-search/client/history": {}, "../../patent-search/client/result-history": {},
  });
  await module.startConversationStream("owner", "id", "new-stream", "新需求");
  const query = calls[0];
  assert.match(query.sql, /pending_approval = CASE WHEN type = 'search' THEN NULL ELSE pending_approval END/);
  assert.match(query.sql, /active_run_id = CASE WHEN type = 'search' THEN NULL ELSE active_run_id END/);
  assert.match(query.sql, /type <> 'search' OR status <> 'active'/);
  assert.match(query.sql, /OR active_stream_id IS NULL/, "新建会话初始为 active，但尚无流，应允许首次提交");
  assert.match(query.sql, /id = \$1 AND resource_id = \$2 AND expires_at >= NOW\(\)/);
  assert.doesNotMatch(query.sql, /search_results\s*=/);
  assert.deepEqual(Array.from(query.params), ["id", "owner", "new-stream", "新需求"]);
});

test("中止的问答片段按原消息编号保存到所属会话", async () => {
  const saved = [];
  const row = { id: "conversation", resource_id: "owner", type: "qa", title: "问答", status: "failed", created_at: new Date(), updated_at: new Date() };
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": { ensureMastraStore: async () => {}, mastraStore: { db: { none: async () => {}, oneOrNone: async (_sql, params) => params[1] === "owner" ? row : null } } },
    "../../../infrastructure/ai/memory": { patentMemory: { saveMessages: async (input) => { saved.push(input); } } },
    "../../qa/server/rag/evidence-history": {}, "../../qa/server/rag/citation-sources": {},
    "../../qa/server/rag/qa-answer": {}, "../../patents/server/repository": {},
    "../../patent-search/client/history": {}, "../../patent-search/client/result-history": {},
  });
  await module.saveInterruptedQaAnswer("owner", "conversation", "answer-id", "部分内容");
  await module.saveInterruptedQaAnswer("other", "conversation", "answer-id", "不应保存");
  assert.equal(saved.length, 1);
  const message = saved[0].messages[0];
  assert.equal(message.id, "answer-id");
  assert.equal(message.resourceId, "owner");
  assert.match(message.content.parts[0].text, /部分内容[\s\S]*生成已中止/);
});

test("读取旧待确认条件时按用户原文恢复 NOT，确认接口读到的也为同一策略", async () => {
  const row = { id: "conversation", resource_id: "owner", type: "search", title: "检索", status: "awaiting_approval", created_at: new Date(), updated_at: new Date(),
    last_message_preview: "新能源汽车的电池热管理技术，但要排除铅酸电池",
    pending_approval: { runId: "old-run", toolCallId: "old-tool", strategy: { topic: "电池热管理", keywords: ["新能源汽车", "电池热管理", "锂离子电池", "非铅酸"], ipcCodes: [], keywordGroups: [
      { keywords: ["新能源汽车"], operator: "AND" }, { keywords: ["电池热管理"], operator: "AND" }, { keywords: ["锂离子电池", "非铅酸"], operator: "OR" },
    ] } },
  };
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": { ensureMastraStore: async () => {}, mastraStore: { db: { none: async () => {}, oneOrNone: async () => row } } },
    "../../../infrastructure/ai/memory": {}, "../../qa/server/rag/evidence-history": {},
    "../../qa/server/rag/citation-sources": {}, "../../qa/server/rag/qa-answer": {}, "../../patents/server/repository": {},
    "../../patent-search/client/history": {}, "../../patent-search/client/result-history": { readLatestPatentSearchResult: () => null },
  });
  const conversation = await module.getConversation("owner", "conversation");
  assert.deepEqual(Array.from(conversation.pendingApproval.strategy.keywords), ["新能源汽车", "电池热管理"]);
  assert.deepEqual(Array.from(conversation.pendingApproval.strategy.excludedKeywords), ["铅酸电池"]);
  assert.equal(conversation.pendingApproval.runId, "old-run");
  assert.equal(row.pending_approval.strategy.keywords.length, 4, "兼容读取不改写原始存储");
});

test("清除待确认策略写入 SQL NULL，省略字段不改写，真实策略仍保留 JSON", async () => {
  const calls = [];
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": {
      ensureMastraStore: async () => {},
      mastraStore: { db: { none: async () => {}, oneOrNone: async (sql, params) => { calls.push({ sql, params }); return null; } } },
    },
    "../../../infrastructure/ai/memory": {},
    "../../qa/server/rag/evidence-history": {}, "../../qa/server/rag/citation-sources": {},
    "../../qa/server/rag/qa-answer": {}, "../../patents/server/repository": {},
    "../../patent-search/client/history": {}, "../../patent-search/client/result-history": {},
  });
  await module.updateConversation("owner", "id", { status: "completed", pendingApproval: null });
  assert.equal(calls[0].params[6], true);
  assert.equal(calls[0].params[7], null, "不能把 null 序列化成 JSON 字符串");
  await module.updateConversation("owner", "id", { status: "completed" });
  assert.equal(calls[1].params[6], false, "省略 pendingApproval 时不得清除已有策略");
  const pending = { runId: "run", toolCallId: "tool", strategy: { topic: "电池" } };
  await module.updateConversation("owner", "id", { pendingApproval: pending });
  assert.deepEqual(JSON.parse(calls[2].params[7]), pending);
});

test("历史 JSON 空值允许重新筛选，活跃流和真实待确认策略仍受保护", async () => {
  const calls = [];
  const module = load("src/modules/conversations/server/service.ts", {
    "../../../infrastructure/database/mastra-store": {
      ensureMastraStore: async () => {},
      mastraStore: { db: { none: async () => {}, oneOrNone: async (sql, params) => { calls.push({ sql, params }); return null; } } },
    },
    "../../../infrastructure/ai/memory": {},
    "../../qa/server/rag/evidence-history": {}, "../../qa/server/rag/citation-sources": {},
    "../../qa/server/rag/qa-answer": {}, "../../patents/server/repository": {},
    "../../patent-search/client/history": {}, "../../patent-search/client/result-history": {},
  });
  await module.updateConversation("owner", "id", { status: "completed" }, "stream-id", true);
  assert.match(calls[0].sql, /pending_approval IS NULL OR pending_approval = 'null'::jsonb/);
  assert.match(calls[0].sql, /status <> 'active' AND status <> 'awaiting_approval'/);
  assert.match(calls[0].sql, /active_stream_id = \$13::uuid/);
  assert.deepEqual(Array.from(calls[0].params).slice(12), ["stream-id", true]);
  await module.reclaimStaleSearchConversation("owner", "id");
  assert.match(calls[1].sql, /pending_approval IS NULL OR pending_approval = 'null'::jsonb/);
  assert.match(calls[1].sql, /updated_at <= NOW\(\) - INTERVAL '90 seconds'/);
});
