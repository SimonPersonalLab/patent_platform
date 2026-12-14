require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
};
const {
  searchStrategySchema,
  patentSearchStrategySchema,
} = require("../../src/modules/patent-search/contracts/agent.ts");
const {
  createApprovedSearch,
  consumeApprovedSearch,
  approvedSearchContextKey,
} = require("../../src/modules/patent-search/server/search-approval.ts");
const base = {
  topic: "电池低温加热",
  keywords: ["电池", "加热"],
  ipcCodes: ["H01M"],
};

test("空关键词允许其他明确条件，但拒绝无条件查询", () => {
  for (const keywords of [[], [" "]]) {
    assert.equal(patentSearchStrategySchema.safeParse({ ...base, keywords }).success, true);
    assert.equal(patentSearchStrategySchema.safeParse({ ...base, keywords, ipcCodes: [] }).success, false);
    assert.equal(patentSearchStrategySchema.safeParse({ ...base, keywords, ipcCodes: [], dateTo: "2025-12-31" }).success, true);
  }
});

test("标准化兼容输入，保留明确的筛选条件和默认项", () => {
  const result = patentSearchStrategySchema.parse({
    ...base,
    keywords: ' [" 电池 ","电池","加热"] ',
    ipcCodes: ["h01m 10/052 (2023.01)", "H01M10/052"],
    dateFrom: "2020年",
    dateTo: "2024",
    kind: "实用新型",
    limit: "30",
  });
  assert.deepEqual(result.keywords, ["电池", "加热"]);
  assert.deepEqual(result.ipcCodes, ["H01M10/052"]);
  assert.equal(result.dateFrom, "2020-01-01");
  assert.equal(result.dateTo, "2024-12-31");
  assert.equal(result.kind, "U");
  assert.equal(result.limit, 30);
  assert.equal(result.keywordMatch, "any");
  assert.equal(result.sortBy, "pub_date_desc");
});

test("错误日期、倒置区间、错误 IPC 和不支持的字段不能静默放宽", () => {
  for (const override of [
    { dateFrom: "2025-02-29" },
    { dateTo: "2026-04-31" },
    { dateFrom: "最近三年" },
    { dateFrom: "2025-01-01", dateTo: "2024-01-01" },
    { ipcCodes: ["新能源汽车"] },
    { ipcCodes: ["Z99Z"] },
    { ipcCodes: ["H01M/052"] },
    { keywords: ["%"] },
    { applicant: "公司_" },
    { keywords: [123] },
    { keywords: "[不是JSON]" },
    { limit: true },
    { limit: 51 },
    { limit: 2.5 },
    { keywordMatch: "OR" },
    { kind: "未知类型" },
    { formula: "TIAB=电池" },
    { offset: 100 },
  ])
    assert.equal(
      patentSearchStrategySchema.safeParse({ ...base, ...override }).success,
      false,
      JSON.stringify(override),
    );
  assert.equal(
    patentSearchStrategySchema.safeParse({ ...base, dateFrom: "2024-02-29" })
      .success,
    true,
  );
  assert.equal(
    patentSearchStrategySchema.safeParse({ ...base, sortBy: "relevance" }).success,
    true,
    "专利检索支持相关性排序",
  );
});

test("列表、长度、数量和整数边界受约束", () => {
  for (const override of [
    { keywords: Array.from({ length: 16 }, (_, i) => `词${i}`) },
    { keywords: ["词".repeat(101)] },
    { topic: "词".repeat(301) },
    { ipcCodes: Array.from({ length: 11 }, (_, i) => `H01M${i}/00`) },
    { limit: 0 },
    { explanation: "词".repeat(1001) },
  ])
    assert.equal(
      patentSearchStrategySchema.safeParse({ ...base, ...override }).success,
      false,
    );
  for (const limit of [1, 50])
    assert.equal(
      patentSearchStrategySchema.parse({ ...base, limit }).limit,
      limit,
    );
  const result = patentSearchStrategySchema.parse({
    ...base,
    applicant: null,
    kind: "不限",
    dateTo: "至今",
  });
  assert.equal(result.applicant, undefined);
  assert.equal(result.kind, undefined);
  assert.equal(result.dateTo, undefined);
});

test("确认必须匹配工具编号，修改后的策略覆盖原参数且不能重复消费", () => {
  const edited = {
    ...base,
    keywords: ["预热"],
    ipcCodes: [],
    keywordMatch: "all",
    limit: 10,
    applicant: "宁德时代",
    dateFrom: "2021-01-01",
    dateTo: "2025-12-31",
    kind: "U",
    sortBy: "pub_date_asc",
  };
  const approved = createApprovedSearch(
    { toolCallId: "call-1", strategy: base },
    edited,
  );
  assert.throws(() => consumeApprovedSearch(approved, "call-2"), /匹配/);
  assert.equal(approved.consumed, false);
  const result = consumeApprovedSearch(approved, "call-1");
  assert.deepEqual(result.keywords, ["预热"]);
  assert.deepEqual(result.ipcCodes, []);
  assert.equal(result.keywordMatch, "all");
  assert.equal(result.limit, 10);
  assert.equal(result.applicant, "宁德时代");
  assert.equal(result.dateFrom, "2021-01-01");
  assert.equal(result.dateTo, "2025-12-31");
  assert.equal(result.kind, "U");
  assert.equal(result.sortBy, "pub_date_asc");
  const cleared = consumeApprovedSearch(
    createApprovedSearch(
      { toolCallId: "call-clear", strategy: edited },
      {
        ...edited,
        applicant: undefined,
        dateFrom: undefined,
        dateTo: undefined,
        kind: undefined,
        sortBy: "pub_date_desc",
      },
    ),
    "call-clear",
  );
  for (const field of ["applicant", "dateFrom", "dateTo", "kind"])
    assert.equal(cleared[field], undefined);
  assert.equal(cleared.sortBy, "pub_date_desc");
  assert.deepEqual(cleared.keywords, edited.keywords);
  assert.deepEqual(cleared.ipcCodes, edited.ipcCodes);
  assert.throws(() => consumeApprovedSearch(approved, "call-1"), /已执行/);
  assert.throws(() => consumeApprovedSearch(undefined, "call-1"), /确认/);
  assert.throws(() =>
    createApprovedSearch({ toolCallId: "call-1", strategy: base }, {}),
  );
});

function loadSearchTool(query, fallback) {
  const source = fs.readFileSync("src/modules/patent-search/server/tools/search-tools.ts", "utf8");
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      require(name) {
        if (name === "../modules/conversations/contracts") return require("../../src/modules/conversations/contracts.ts");
        if (name === "@mastra/core/tools")
          return { createTool: (definition) => definition };
        if (name === "../../contracts/agent")
          return require("../../src/modules/patent-search/contracts/agent.ts");
        if (name === "../ipc/diagnostics")
          return require("../../src/modules/patent-search/server/ipc/diagnostics.ts");
        if (name === "../search-approval")
          return require("../../src/modules/patent-search/server/search-approval.ts");
        if (name.endsWith("patent-search/service"))
          return { searchPatents: query, searchPatentsPostgres: fallback };
        if (name === "@/modules/patent-search/server/search/client")
          return require("../../src/modules/patent-search/server/search/client.ts");
        if (name.startsWith("@/")) return {};
        return require(name);
      },
    },
  );
  return exports.searchPatentsTool;
}

test("AI 确认检索在未配置 OpenSearch 时使用 PG 并返回降级说明", async () => {
  const { OpenSearchNotConfiguredError } = require("../../src/modules/patent-search/server/search/client.ts");
  let reason;
  const tool = loadSearchTool(async () => { throw new OpenSearchNotConfiguredError(); }, async (_params, value) => {
    reason = value;
    return { items: [], total: 0, limit: 10, offset: 0, degraded: true, degradedSample: true, effectiveSearchScope: "title_abstract", degradationNotice: "仅展示候选" };
  });
  const approved = createApprovedSearch({ toolCallId: "call-1", strategy: base }, base);
  const result = await tool.execute(base, { agent: { toolCallId: "call-1" }, requestContext: { get: () => approved } });
  assert.equal(reason, "not_configured");
  assert.equal(result.degradedSample, true);
  assert.equal(tool.outputSchema.safeParse(result).success, true);
});

test("工具使用确认参数查询一次；零结果也不自动移除 IPC", async () => {
  const calls = [];
  const tool = loadSearchTool(async (strategy) => {
    calls.push(strategy);
    return { total: 0, items: [], limit: strategy.limit, offset: 0 };
  });
  const edited = { ...base, keywords: ["预热"], limit: 10 };
  const approved = createApprovedSearch(
    { toolCallId: "call-1", strategy: base },
    edited,
  );
  const context = {
    agent: { toolCallId: "call-1" },
    requestContext: {
      get: (key) => (key === approvedSearchContextKey ? approved : undefined),
    },
  };
  const result = await tool.execute(base, context);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].keywords, ["预热"]);
  assert.deepEqual(calls[0].ipcCodes, ["H01M"]);
  assert.equal(result.total, 0);
  assert.equal(result.relaxed, false);
  await assert.rejects(tool.execute(base, context), /已执行/);
  assert.equal(calls.length, 1);
});

test("确认接口拒绝缺少策略的修改确认和额外参数", () => {
  const source = fs.readFileSync("app/api/agent/approvals/route.ts", "utf8");
  const start = source.indexOf("const requestSchema =");
  const code = source.slice(
    start,
    source.indexOf("export async function POST"),
  );
  const context = { z: require("zod").z, patentSearchStrategySchema };
  vm.runInNewContext(code + "\nglobalThis.schema = requestSchema;", context);
  const request = {
    conversationId: "00000000-0000-4000-8000-000000000001",
    runId: "run-1",
    toolCallId: "call-1",
    decision: "edit-and-approve",
  };
  assert.equal(context.schema.safeParse(request).success, false);
  assert.equal(
    context.schema.safeParse({ ...request, strategy: base }).success,
    true,
  );
  assert.equal(
    context.schema.safeParse({ ...request, strategy: base, unexpected: true })
      .success,
    false,
  );
  assert.equal(
    context.schema.safeParse({ ...request, decision: "cancel" }).success,
    true,
  );
});

test("恢复检索会传递确认策略并将零结果作为正常完成返回", async () => {
  const calls = [];
  const tool = loadSearchTool(async (strategy) => {
    calls.push(strategy);
    return { total: 0, items: [], limit: strategy.limit, offset: 0 };
  });
  const searchAgent = {
    async approveToolCall(options) {
      return {
        fullStream: (async function* () {
          const result = await tool.execute(base, {
            agent: { toolCallId: options.toolCallId },
            requestContext: options.requestContext,
          });
          yield {
            type: "tool-result",
            payload: { toolName: "searchPatentsTool", result },
          };
        })(),
      };
    },
  };
  const exports = {};
  const context = {
    exports,
    TextEncoder,
    ReadableStream,
    process,
    console,
    require(name) {
      if (name === "@/infrastructure/ai/runtime-config") return require(name);
      if (name === "../modules/patent-search/domain/exclusion-policy") return require("../../src/modules/patent-search/domain/exclusion-policy.ts");
      if (name === "../modules/patent-search/server/search-strategy/intent") return require("../../src/modules/patent-search/server/search-strategy/intent.ts");
      if (name === "../infrastructure/ai/model-error") return require("../../src/infrastructure/ai/model-error.ts");
      if (name === "../modules/qa/server/rag/input-budget")
        return require("../../src/modules/qa/server/rag/input-budget.ts");
      if (name === "@mastra/core/request-context")
        return { RequestContext: class extends Map {} };
      if (name === "ai") return { hasToolCall: () => () => true };
      if (name === "../modules/patent-search/contracts/agent") return require("../../src/modules/patent-search/contracts/agent.ts");
      if (name === "../modules/patent-search/server/search-approval")
        return require("../../src/modules/patent-search/server/search-approval.ts");
      if (name === "./mastra")
        return { mastra: { getAgent: () => searchAgent } };
      if (name === "../modules/conversations/server/service")
        return { updateConversation: async () => {} };
      if (name === "../modules/qa/server/rag/qa") return {};
      if (name === "../modules/qa/server/rag/qa-answer")
        return require("../../src/modules/qa/server/rag/qa-answer.ts");
      if (name === "../modules/qa/server/rag/citation-sources")
        return require("../../src/modules/qa/server/rag/citation-sources.ts");
      if (name === "../modules/patents/domain/patent-number")
        return require("../../src/modules/patents/domain/patent-number.ts");
      if (name === "../modules/patent-search/domain/request-policy")
        return require("../../src/modules/patent-search/domain/request-policy.ts");
      if (name === "../modules/qa/server/rag/patent-qa") return {};
      if (name === "../modules/qa/server/tools/qa-tools") return {};
      if (name === "../modules/patent-search/server/services/patent-search/service" || name === "../modules/patents/server/repository") return {};
      throw new Error(`unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync("src/bootstrap/agent-runtime.ts", "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
  const stream = exports.createAgentResponse({
    conversation: {
      id: "conversation-1",
      title: "测试",
      activeRunId: "run-1",
      pendingApproval: { toolCallId: "call-1", strategy: base },
    },
    resourceId: "test",
    mode: "search",
    resume: {
      decision: "approve",
      strategy: {
        ...base,
        keywords: ["预热"],
        ipcCodes: [],
        keywordMatch: "all",
      },
    },
  });
  const events = [];
  for await (const chunk of stream)
    events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].keywords, ["预热"]);
  assert.deepEqual(calls[0].ipcCodes, []);
  assert.equal(calls[0].keywordMatch, "all");
  assert.equal(
    events.some((event) => event.type === "search-results"),
    true,
  );
  assert.equal(
    events.some((event) => event.type === "error"),
    false,
  );
  assert.equal(events.at(-1).status, "completed");
});
