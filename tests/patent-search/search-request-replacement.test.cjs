require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(path, imports) {
  const context = {
    exports: {},
    Request,
    Response,
    console: { error() {} },
    require: (name) => imports[name] || require(name),
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
  return context.exports;
}
const id = "7620981c-24cd-4ed9-aeb0-6a439a1630ff";
const pending = {
  runId: "old-run",
  toolCallId: "old-tool",
  strategy: { topic: "固态电池", keywords: ["固态电池"], ipcCodes: [] },
};
const previousResult = { items: [{ id: "previous", title: "已有检索结果" }] };
function harness(options = {}) {
  let conversation = {
    id,
    type: "search",
    status: "awaiting_approval",
    title: "检索",
    activeRunId: "old-run",
    pendingApproval: pending,
    searchResults: previousResult,
    ...options.conversation,
  };
  const calls = [];
  const imports = {
    "@/modules/patent-search/server/confirmed-search": {},
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "owner",
    },
    "@/modules/conversations/contracts": {
      agentModeSchema: require("zod").z.enum([
        "qa",
        "search",
        "auto",
        "disclosure",
        "report",
      ]),
    },
    "@/modules/conversations/server/service": {
      getConversation: async (resource, requested) => {
        calls.push(["read", resource, requested]);
        return options.missing ? null : conversation;
      },
      createConversation: async (_owner, type) => {
        calls.push(["create"]);
        return {
          ...conversation,
          type,
          status: "active",
          pendingApproval: null,
        };
      },
      titleFromMessage: (text) => text.slice(0, 30),
      startConversationStream: async (...args) => {
        calls.push(["start", ...args]);
        if (options.race) return null;
        conversation = {
          ...conversation,
          status: "active",
          pendingApproval: null,
          activeRunId: null,
        };
        return { id };
      },
      startApprovalStream: async () => {
        calls.push(["approval-start"]);
        return { id };
      },
    },
    "@/bootstrap/agent-runtime": {
      agentStreamHeaders: { "Content-Type": "text/event-stream" },
      createAgentResponse: (input) => {
        calls.push(["generate", input]);
        return 'data: {"type":"done"}\n\n';
      },
    },
    "@/infrastructure/operations/cancellation": {
      registerStreamOperation: () => ({
        run: (callback) => callback(),
        finish: () => calls.push(["finish"]),
      }),
    },
  };
  return { ...load("app/api/agent/chat/route.ts", imports), imports, calls };
}
const request = (body, headers = {}) =>
  new Request("http://localhost/api/agent/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test("待确认时提交新需求直接启动独立生成，并保留原会话及已检索结果", async () => {
  const api = harness();
  const response = await api.POST(
    request({
      conversationId: id,
      mode: "search",
      message: "改为查询电池散热",
    }),
  );
  assert.equal(response.status, 200);
  const input = api.calls.find((call) => call[0] === "generate")[1];
  assert.equal(input.conversation.id, id);
  assert.equal(input.conversation.pendingApproval, null);
  assert.equal(input.conversation.activeRunId, null);
  assert.equal(input.message, "改为查询电池散热");
  assert.equal(input.resume, undefined);
  assert.equal(input.conversation.searchResults, previousResult);
  assert(
    !api.calls.some((call) => ["create", "approval-start"].includes(call[0])),
  );
  assert.deepEqual(api.calls.find((call) => call[0] === "start").slice(1, 3), [
    "owner",
    id,
  ]);
});

test("新建检索会话初始 active 状态允许开始第一次生成", async () => {
  const api = harness();
  const response = await api.POST(
    request({ mode: "search", message: "电池热管理" }),
  );
  assert.equal(response.status, 200);
  assert(api.calls.some((call) => call[0] === "create"));
  assert(api.calls.some((call) => call[0] === "start"));
  assert.equal(
    api.calls.find((call) => call[0] === "generate")[1].conversation
      .pendingApproval,
    null,
  );
});

test("新需求已接管后旧确认链接不能继续执行旧策略", async () => {
  const api = harness();
  await api.POST(
    request({ conversationId: id, mode: "search", message: "电池冷却" }),
  );
  const approval = load("app/api/agent/approvals/route.ts", api.imports);
  const response = await approval.POST(
    request({
      conversationId: id,
      runId: "old-run",
      toolCallId: "old-tool",
      decision: "approve",
    }),
  );
  assert.equal(response.status, 404);
  assert(!api.calls.some((call) => call[0] === "approval-start"));
  api.imports["@/modules/conversations/server/service"].getConversation =
    async () => ({
      id,
      type: "search",
      status: "awaiting_approval",
      pendingApproval: {
        runId: "new-run",
        toolCallId: "new-tool",
        strategy: pending.strategy,
      },
    });
  const stale = await approval.POST(
    request({
      conversationId: id,
      runId: "old-run",
      toolCallId: "old-tool",
      decision: "approve",
    }),
  );
  assert.equal(stale.status, 409);
  assert(!api.calls.some((call) => call[0] === "approval-start"));
});

test("并发状态变化时提示重试，不覆盖正在执行的检索", async () => {
  const api = harness({ race: true });
  const response = await api.POST(
    request({ conversationId: id, mode: "search", message: "电池散热" }),
  );
  assert.equal(response.status, 409);
  assert.equal(api.calls.filter((call) => call[0] === "finish").length, 1);
  assert(!api.calls.some((call) => call[0] === "generate"));
});

test("非法新输入不会清除旧条件，也不能绕过会话归属及类型限制", async () => {
  for (const [options, input, headers, expected] of [
    [{}, { mode: "search", message: " " }, {}, 400],
    [
      {},
      { mode: "search", message: "电池" },
      { "x-operation-id": "invalid" },
      400,
    ],
    [{ missing: true }, { mode: "search", message: "电池" }, {}, 404],
    [
      { conversation: { type: "qa" } },
      { mode: "search", message: "电池" },
      {},
      409,
    ],
    [
      { conversation: { type: "qa" } },
      { mode: "qa", message: "你好" },
      {},
      409,
    ],
  ]) {
    const api = harness(options);
    assert.equal(
      (await api.POST(request({ conversationId: id, ...input }, headers)))
        .status,
      expected,
    );
    assert(!api.calls.some((call) => ["start", "generate"].includes(call[0])));
  }
});
