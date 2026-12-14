require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const ts = require("typescript");

function consumer() {
  const file = path.resolve(__dirname, "../../src/modules/workspace/client/agent-stream.ts");
  const sourceRequire = createRequire(file);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, TextDecoder, Date,
    require: (name) => name === "@/shared/ui/sonner" ? { toast: { warning() {}, error() {} } } : sourceRequire(name),
  });
  const state = { conversationId: null, messages: [], approval: null, results: [], searchSnapshot: null };
  const options = { conversationId: null, loadConversations: async (id) => { state.refreshed = id; } };
  for (const key of Object.keys(state))
    options[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value) => {
      state[key] = typeof value === "function" ? value(state[key]) : value;
    };
  return { state, consume: exports.createAgentStreamConsumer(options) };
}
function response(events, chunkSize = 7) {
  const bytes = new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  return new Response(new ReadableStream({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += chunkSize)
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
    controller.close();
  } }));
}

test("分段流保留中文、证据及消息身份，并刷新服务端返回的会话", async () => {
  const { consume, state } = consumer();
  await consume(response([
    { type: "conversation", conversationId: "conversation-1" },
    { type: "rag-sources", data: { status: "completed", sources: [{ id: "evidence-1" }] } },
    { type: "text-delta", content: "电池" },
    { type: "text-delta", content: "冷却方案" },
  ], 1));
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].content, "电池冷却方案");
  assert.equal(state.messages[0].rag.sources[0].id, "evidence-1");
  assert.equal(state.conversationId, "conversation-1");
  assert.equal(state.refreshed, "conversation-1");
});

test("零命中检索替换旧结果并显示空结果说明，后续错误清除待确认状态", async () => {
  const { consume, state } = consumer();
  state.results = [{ id: "old-patent" }];
  await consume(response([
    { type: "approval-required", runId: "run-1", toolCallId: "call-1", strategy: {} },
    { type: "search-results", data: { total: 0, items: [] } },
    { type: "error", message: "连接失败" },
  ]));
  assert.equal(state.results.length, 0);
  assert.equal(state.approval, null);
  assert.match(state.messages[0].content, /未找到符合/);
  assert.doesNotMatch(state.messages[0].content, /连接失败/);
  assert.equal(state.messages[0].requestError, "请求未完成：连接失败");
  await consume(response([{ type: "search-results", data: { total: 1, items: [{ id: "new" }] } }]));
  assert.match(state.messages[0].content, /未找到符合/);
  assert.equal(state.messages[0].requestError, undefined);
});

test("没有正文的错误独立展示，重试后不留空白消息", async () => {
  const { consume, state } = consumer();
  await consume(response([{ type: "error", message: "连接中断" }]));
  assert.equal(state.messages[0].requestError, "请求未完成：连接中断");
  assert.equal(state.messages[0].content, "");
  await consume(response([{ type: "approval-required", strategy: {} }]));
  assert.equal(state.messages.length, 0);
});
