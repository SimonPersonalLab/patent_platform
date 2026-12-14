require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm"),
  ts = require("typescript");
const cancellation = require("../../src/infrastructure/operations/cancellation.ts");
const clientErrors = require("../../src/modules/patent-search/server/search/client.ts");
function load(file, imports) {
  const context = {
    exports: {},
    Request,
    Response,
    ReadableStream,
    TextEncoder,
    console: { error() {} },
    require: (name) => {
      if (name in imports) return imports[name];
      if (name.includes("agent-runtime"))
        throw Error("确认后不应加载或调用模型运行时");
      return require(name);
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
const id = "7620981c-24cd-4ed9-aeb0-6a439a1630ff";
const initial = {
  topic: "电池",
  keywords: ["电池"],
  ipcCodes: [],
  keywordMatch: "all",
};
function harness(options = {}) {
  const calls = [],
    patches = [];
  let row = {
    id,
    type: "search",
    title: "电池",
    status: "awaiting_approval",
    pendingApproval: { runId: "run", toolCallId: "tool", strategy: initial },
    searchResults: { items: [{ id: "old" }] },
  };
  const service = {
    getConversation: async () => row,
    startApprovalStream: async () => {
      if (row.status !== "awaiting_approval") return null;
      row = { ...row, status: "active", pendingApproval: null };
      return { id };
    },
    updateConversation: async (_owner, _id, patch) => {
      patches.push(patch);
      row = { ...row, ...patch };
      return row;
    },
    failAbortedConversation: async () => {
      row = { ...row, status: "failed" };
      return true;
    },
  };
  const stream = load("src/modules/patent-search/server/confirmed-search.ts", {
    "@/modules/conversations/server/service": service,
    "./search/client": clientErrors,
    "./services/patent-search/service": {
      searchPatents: async (params) => {
        calls.push(params);
        if (options.error) throw options.error;
        if (options.query) return options.query();
        return {
          items: [],
          total: 0,
          paginatedAll: true,
          limit: 10,
          offset: 0,
        };
      },
      searchPatentsPostgres: async (_params, reason) => {
        calls.push(reason);
        return { items: [], total: 0, degraded: true };
      },
    },
  });
  const api = load("app/api/agent/approvals/route.ts", {
    "@/modules/conversations/server/service": service,
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "confirmed-test-owner",
    },
    "@/infrastructure/operations/cancellation": cancellation,
    "@/modules/patent-search/server/confirmed-search": stream,
  });
  return { ...api, calls, patches };
}
const request = (body = {}, operationId) =>
  new Request("http://localhost/api/agent/approvals", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(operationId ? { "x-operation-id": operationId } : {}),
    },
    body: JSON.stringify({
      conversationId: id,
      runId: "run",
      toolCallId: "tool",
      decision: "approve",
      ...body,
    }),
  });
const events = async (response) =>
  (await response.text())
    .trim()
    .split("\n\n")
    .map((line) => JSON.parse(line.slice(6)));

test("确认后直接执行一次检索，无模型调用，零结果正常完成且保存用户修改", async () => {
  const api = harness();
  const strategy = {
    ...initial,
    keywords: ["散热"],
    excludedKeywords: ["水冷"],
    applicant: "企业",
  };
  const response = await api.POST(
    request({ decision: "edit-and-approve", strategy }),
  );
  assert.equal(response.status, 200);
  const output = await events(response);
  assert.equal(api.calls.length, 1);
  assert.deepEqual(Array.from(api.calls[0].keywords), ["散热"]);
  assert.deepEqual(Array.from(api.calls[0].excludedKeywords), ["水冷"]);
  assert.equal(api.calls[0].searchScope, "all");
  assert.equal(api.calls[0].browseAll, true);
  assert.equal(output.find((e) => e.type === "search-results").data.total, 0);
  assert.equal(output.at(-1).status, "completed");
  assert.equal(api.patches.at(-1).pendingApproval, null);
  assert.equal((await api.POST(request())).status, 404, "同一确认不能执行两次");
});

test("直接确认使用已保存策略，旧确认和非法条件不能启动检索", async () => {
  const api = harness();
  assert.equal(
    (await api.POST(request({ toolCallId: "old-tool" }))).status,
    409,
  );
  assert.equal(
    (
      await api.POST(
        request({
          decision: "edit-and-approve",
          strategy: { ...initial, keywords: [] },
        }),
      )
    ).status,
    400,
  );
  assert.equal(api.calls.length, 0);
  await events(await api.POST(request()));
  assert.deepEqual(Array.from(api.calls[0].keywords), ["电池"]);
});

test("OpenSearch 不可用时保留原降级通道，查询失败不覆盖旧结果或报模型超时", async () => {
  const fallback = harness({
    error: new clientErrors.OpenSearchUnavailableError("timeout"),
  });
  const result = await events(await fallback.POST(request()));
  assert.equal(fallback.calls[1], "unavailable");
  assert.equal(
    result.find((e) => e.type === "search-results").data.degraded,
    true,
  );
  const failed = harness({ error: new Error("database failure") });
  const output = await events(await failed.POST(request()));
  assert.equal(
    output.find((e) => e.type === "error").code,
    "patent_search_failed",
  );
  assert.equal(output.at(-1).status, "failed");
  assert(!failed.patches.some((patch) => patch.searchResults));
});

test("SQL statement timeout 明确显示数据库超时，不误报模型排队", async () => {
  const api = harness({ error: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) });
  const output = await events(await api.POST(request()));
  assert.match(output.find(event => event.type === "error").message, /专利数据库检索超时/);
  assert.doesNotMatch(output.find(event => event.type === "error").message, /模型|排队/);
});

test("取消正在执行的确认检索会清理流，晚到结果不得保存", async () => {
  let release, started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const api = harness({
    query: () => {
      started();
      return pending;
    },
  });
  const opId = require("node:crypto").randomUUID();
  const response = await api.POST(request({}, opId));
  const consuming = events(response);
  await ready;
  await cancellation.cancelOperation("confirmed-test-owner", opId);
  const output = await consuming;
  assert.equal(output.find((e) => e.type === "error").code, "search_cancelled");
  release({ items: [{ id: "late" }], total: 1 });
  await new Promise(setImmediate);
  assert(!api.patches.some((patch) => patch.searchResults));
});
