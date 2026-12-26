require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(path, imports = {}) {
  const context = {
    exports: {},
    Response,
    Request,
    SyntaxError,
    console: { error() {}, warn() {} },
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
const contracts = load("src/modules/patent-search/contracts/agent.ts");
const { OpenSearchUnavailableError, OpenSearchNotConfiguredError, OpenSearchError } = require("../../src/modules/patent-search/server/search/client.ts");
const strategy = {
  topic: "电池散热",
  keywords: ["电池", "散热"],
  keywordMatch: "all",
  ipcCodes: [],
  kind: "U",
  searchScope: "all",
};
const id = "7620981c-24cd-4ed9-aeb0-6a439a1630ff";

test("排除词独立校验，兼容旧策略，并拒绝矛盾条件和超长列表", () => {
  assert.equal(contracts.patentSearchStrategySchema.parse(strategy).excludedKeywords, undefined);
  const valid = contracts.patentSearchStrategySchema.parse({ ...strategy, excludedKeywords: " 铅酸电池、铅酸蓄电池、铅酸电池 " });
  assert.deepEqual(Array.from(valid.excludedKeywords), ["铅酸电池", "铅酸蓄电池"]);
  for (const excludedKeywords of ["电池", Array.from({ length: 16 }, (_, n) => `排除${n}`), ["词".repeat(101)], [123]])
    assert.equal(contracts.patentSearchStrategySchema.safeParse({ ...strategy, excludedKeywords }).success, false);
  assert.equal(contracts.patentSearchStrategySchema.safeParse({ topic: "只排除", keywords: [], ipcCodes: [], excludedKeywords: ["铅酸电池"] }).success, false);
});

test("数据库后备检索对任一排除词执行 NOT，处理空字段和字面通配符，计数保持相同条件", async () => {
  const calls = [];
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {},
    "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": { getPatentPool: () => ({ connect: async () => ({
      query: async (sql, params) => { calls.push({ sql, params }); return { rows: sql.includes("COUNT(*)") ? [{ n: 0 }] : [] }; },
      release() {},
    }) }) },
  });
  await service.searchPatents({ id, excludedKeywords: ["铅酸电池", "50%_\\" ] }, { backend: "postgres" });
  for (const call of calls) {
    assert.match(call.sql, /NOT \(COALESCE\(p\.title::text, ''\) ILIKE \$2 OR COALESCE\(p\.abstract::text, ''\) ILIKE \$2\)/);
    assert.match(call.sql, /AND NOT \(COALESCE\(p\.title::text, ''\) ILIKE \$3/);
    assert.deepEqual(Array.from(call.params).slice(0, 3), [id, "%铅酸电池%", "%50\\%\\_\\\\%"]);
    assert.doesNotMatch(call.sql, /description_text|claims_text/);
  }
});

test("数据库按表达式原层级编译，不额外要求 OR 分支的所有正向词共同命中", async () => {
  const calls = [];
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {}, "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": { getPatentPool: () => ({ connect: async () => ({
      query: async (sql, params) => { calls.push({ sql, params }); return { rows: sql.includes("COUNT(*)") ? [{ n: 0 }] : [] }; }, release() {},
    }) }) },
  });
  await service.searchPatents({ id, keywords: ["不应当参与查询的旧词"], keywordExpression: "(电池 AND NOT 铅酸电池) OR 电容", dateTo: "2025-12-31" }, { backend: "postgres" });
  assert.deepEqual(Array.from(calls[1].params), [id, "%电池%", "%铅酸电池%", "%电容%", "2025-12-31"]);
  for (const call of calls) {
    assert.match(call.sql, /AND \(NOT \(COALESCE\(p\.title::text, ''\) ILIKE \$3/);
    assert.match(call.sql, / OR \(COALESCE\(p\.title::text, ''\) ILIKE \$4/);
    assert.doesNotMatch(call.sql, /p\.title ILIKE ANY/);
  }
});
test("数据库后备相关性排序按关键词加权，计数不包含排序参数", async () => {
  const calls = [];
  const client = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return sql.includes("COUNT(*)") ? { rows: [{ n: 0 }] } : { rows: [] };
    },
    release() {},
  };
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {},
    "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": {
      getPatentPool: () => ({ connect: async () => client }),
    },
  });
  await service.searchPatents({ id, keywords: ["电池"], sortBy: "relevance" });
  assert.match(calls[0].sql, /p\.title::text ILIKE \$3 THEN 4/);
  assert.match(calls[0].sql, /p\.abstract::text ILIKE \$3 THEN 2/);
  assert.equal(calls[0].params.length, 5);
  assert.equal(calls[1].params.length, 2);
  calls.length = 0;
  await service.searchPatents({ id, keywords: ["电池"], sortBy: "relevance", boundedRecall: true });
  assert.doesNotMatch(calls[0].sql, /ORDER BY/);
  assert.equal(calls[0].params.length, 4);
});
test("问答遇到 OpenSearch 超时时改查标题摘要，保留查询条件和公开日排序", async () => {
  const queries = [];
  let primaryError = new OpenSearchUnavailableError("OpenSearch 请求超时");
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {},
    "../../../domain/formula": {},
    "../../search/search": {
      getPatentSearchConfig: () => ({}),
      searchOpenSearchPatents: async () => { throw primaryError; },
    },
    "../../../../../infrastructure/database/patent-store": {
      getPatentPool: () => ({
        connect: async () => ({
          async query(sql, params) {
            queries.push({ sql, params });
            return { rows: sql.includes("p.doc_number,") ? [{ id, title: "自动泊车" }] : [] };
          },
          release() {},
        }),
      }),
    },
  });
  const input = {
    keywords: ["自动泊车"],
    keywordMatch: "all",
    applicant: "测试企业",
    sortBy: "pub_date_asc",
    timeoutMs: 15_000,
    includeTotal: false,
  };
  const result = await service.searchQaPatents(input);
  assert.equal(result.items[0].id, id);
  assert.equal(result.effectiveSearchScope, "title_abstract");
  assert.equal(result.degraded, true);
  assert.equal(result.totalIsExact, false);
  assert.deepEqual(Array.from(queries[1].params), ["10000"]);
  assert.match(queries[2].sql, /ORDER BY p\.pub_date ASC/);
  assert.deepEqual(Array.from(queries[2].params).slice(0, 2), ["%自动泊车%", "%测试企业%"]);
  assert(!queries.some(({ sql }) => sql.includes("COUNT(*)")));

  queries.length = 0;
  primaryError = new OpenSearchError(403, "security_exception");
  await assert.rejects(service.searchQaPatents(input), (error) => error === primaryError);
  assert.equal(queries.length, 0);
});
test("降级检索绕过 OpenSearch，保留同义词分组并使用 PG 游标翻页", async () => {
  const calls = [];
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 3 }] };
      if (/SELECT\s+p\.id,/.test(sql)) {
        const offset = params.at(-1);
        return { rows: (offset === 0 ? [1, 2] : [3]).map((id) => ({ id, title: "电池", abstract: "液冷" })) };
      }
      return { rows: [] };
    },
    release() {},
  };
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {},
    "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": { getPatentPool: () => ({ connect: async () => client }) },
  });
  const input = { keywords: ["电池", "蓄电池", "液冷"], keywordGroups: [{ keywords: ["电池", "蓄电池"], operator: "OR" }], searchScope: "all", browseAll: true, limit: 2 };
  const first = await service.searchPatentsPostgres(input);
  assert.equal(first.degraded, true);
  assert.equal(first.nextCursor, "pg:2");
  assert.equal(first.paginatedAll, true);
  const select = calls.find((call) => /SELECT\s+p\.id,/.test(call.sql));
  assert.match(select.sql, /\(p\.title ILIKE \$1 OR p\.abstract ILIKE \$1\) OR \(p\.title ILIKE \$2 OR p\.abstract ILIKE \$2\)/);
  assert.match(select.sql, /\(p\.title ILIKE \$3 OR p\.abstract ILIKE \$3\)/);
  assert.deepEqual(Array.from(select.params.slice(0, 3)), ["%电池%", "%蓄电池%", "%液冷%"]);
  const second = await service.searchPatentsPostgres({ ...input, cursor: first.nextCursor });
  assert.equal(second.offset, 2);
  assert.equal(second.nextCursor, undefined);
  await assert.rejects(service.searchPatentsPostgres({ ...input, cursor: "bad" }), /分页游标无效/);
});
test("完整检索超时时仅返回有限候选，并明确不提供完整总数或翻页", async () => {
  const calls = [];
  let failed = false;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/SELECT\s+p\.id,/.test(sql)) {
        if (!failed) { failed = true; throw Object.assign(new Error("timeout"), { code: "57014" }); }
        return { rows: [{ id: "1", title: "电池" }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {}, "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": { getPatentPool: () => ({ connect: async () => client }) },
  });
  const result = await service.searchPatentsPostgres({ keywords: ["电池"], browseAll: true, limit: 10 }, "not_configured");
  assert.equal(result.degradedSample, true);
  assert.equal(result.totalIsExact, false);
  assert.equal(result.nextCursor, undefined);
  assert.match(result.degradationNotice, /未排序候选/);
  const queries = calls.filter((call) => /SELECT\s+p\.id,/.test(call.sql));
  assert.equal(queries.length, 2);
  assert.doesNotMatch(queries[1].sql, /ORDER BY/);
  assert(!calls.some((call) => /COUNT\(\*\)/.test(call.sql)));
});
test("模型把关键词分组编码为JSON字符串时还原完整关系", () => {
  const groups = [
    { keywords: ["电池", "蓄电池"], operator: "OR" },
    { keywords: ["容量检测"], operator: "AND" },
  ];
  for (const value of [
    groups,
    JSON.stringify(groups),
    JSON.stringify(JSON.stringify(groups)),
  ]) {
    const parsed = contracts.patentSearchStrategySchema.parse({
      ...strategy,
      keywordGroups: value,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.keywordGroups)), groups);
  }
  const parsed = contracts.patentSearchStrategySchema.parse({
    ...strategy,
    keywordGroups: JSON.stringify([
      { keywords: '["电池","蓄电池"]', operator: "or" },
    ]),
  });
  assert.equal(parsed.keywordGroups[0].operator, "OR");
  assert.equal(parsed.keywordGroups[0].keywords.length, 2);
});
test("不将无法解析的字符串猜测成分组，也不执行其中代码", () => {
  for (const value of [
    "(电池 OR 蓄电池) AND 容量检测",
    "process.exit(1)",
    JSON.stringify([{ keywords: ["电池"], operator: "XOR" }]),
    "[broken",
  ])
    assert.equal(
      contracts.patentSearchStrategySchema.safeParse({
        ...strategy,
        keywordGroups: value,
      }).success,
      false,
    );
});
test("发明专利输入按组接受，确认策略保留同义词分组", () => {
  const parsed = contracts.patentSearchStrategySchema.parse({
    ...strategy,
    kind: "发明专利",
    keywordGroups: [
      { keywords: ["电池"], operator: "AND" },
      { keywords: ["散热"], operator: "AND" },
    ],
  });
  assert.equal(parsed.kind, "I");
  assert.equal(parsed.keywordGroups.length, 2);
});
const request = (body) =>
  new Request("http://localhost/api/agent/patent-search/run", {
    method: "POST",
    body: JSON.stringify(body),
  });
function route(options = {}) {
  const calls = [];
  const current = {
    id,
    type: "search",
    status: "completed",
    searchResults: { items: [{ id: "old" }] },
    ...options.conversation,
  };
  const api = load("app/api/agent/patent-search/run/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "owner",
    },
    "@/modules/conversations/server/service": {
      titleFromMessage: (message) => message.slice(0, 30),
      getConversation: async (owner, key) => {
        calls.push(["read", owner, key]);
        return options.missing ? null : current;
      },
      getConversationMessages: async () => {
        calls.push(["recover"]);
      },
      reclaimStaleSearchConversation: async () => {
        calls.push(["reclaim"]);
        return !!options.stale;
      },
      createConversation: async (...args) => {
        calls.push(["create", ...args]);
        return current;
      },
      updateConversation: async (owner, key, patch, streamId, onlyWhenNotActive) => {
        calls.push(["save", owner, key, patch]);
        if (options.stateChanged && onlyWhenNotActive) return null;
        return {
          searchResults: {
            ...patch.searchResults,
          },
        };
      },
    },
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async (params) => {
        calls.push(["search", params]);
        if (options.searchError) throw options.searchError;
        if (options.fail) throw new Error("offline");
        return {
          items: [],
          total: 0,
          retrieval: {
            backend: "opensearch",
            vector: { status: "empty", count: 0 },
            warnings: [],
          },
        };
      },
      searchPatentsPostgres: async (params, reason) => {
        calls.push(["fallback", params, reason]);
        if (options.fallbackFail) throw new Error("postgres unavailable");
        return { items: [], total: 0, limit: 10, offset: 0, paginatedAll: true, degraded: true, effectiveSearchScope: "title_abstract", degradationNotice: "已降级为标题/摘要检索" };
      },
    },
  });
  return { ...api, calls };
}
test("OpenSearch 连接故障时一次请求直接降级并保存可见标记", async () => {
  const api = route({ searchError: new OpenSearchUnavailableError("连接超时") });
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.degraded, true);
  assert.equal(data.searchResults.degraded, true);
  assert.equal(data.searchResults.effectiveSearchScope, "title_abstract");
  assert.match(data.message, /标题\/摘要/);
  assert.deepEqual(api.calls.map((call) => call[0]), ["read", "search", "fallback", "save"]);
  assert.equal(api.calls[2][1].searchScope, "all");
});
test("没有配置 OpenSearch 时工作台仍可检索并告知用户", async () => {
  const api = route({ searchError: new OpenSearchNotConfiguredError() });
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).degraded, true);
  assert.equal(api.calls.find((call) => call[0] === "fallback")[2], "not_configured");
});
test("认证或其他故障不自动降级，降级查询失败不覆盖旧结果", async () => {
  for (const options of [
    { searchError: new OpenSearchError(403, "security_exception") },
    { searchError: new Error("query error") },
    { searchError: new OpenSearchUnavailableError("超时"), fallbackFail: true },
  ]) {
    const api = route(options);
    assert.equal((await api.POST(request({ conversationId: id, strategy }))).status, 500);
    assert(!api.calls.some((call) => call[0] === "save"));
    assert.equal(api.calls.some((call) => call[0] === "fallback"), !!options.fallbackFail);
  }
});
test("降级结果翻页继续使用 PG，全文游标故障提示重新检索", async () => {
  const calls = [];
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async () => { calls.push("opensearch"); throw new OpenSearchUnavailableError("timeout"); },
      searchPatentsPostgres: async (params) => { calls.push(["postgres", params.cursor]); return { items: [], degraded: true }; },
    },
  });
  assert.equal((await page.POST(request({ strategy, cursor: "pg:10" }))).status, 200);
  const failure = await page.POST(request({ strategy, cursor: "opensearch-cursor" }));
  assert.equal(failure.status, 503);
  assert.match((await failure.json()).error, /重新检索/);
  assert.deepEqual(calls, [["postgres", "pg:10"], "opensearch"]);
});
test("未配置 OpenSearch 时，历史策略首屏也使用 PG", async () => {
  const calls = [];
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async () => { throw new OpenSearchNotConfiguredError(); },
      searchPatentsPostgres: async (_params, reason) => { calls.push(reason); return { items: [], degraded: true }; },
    },
  });
  assert.equal((await page.POST(request({ strategy }))).status, 200);
  assert.deepEqual(calls, ["not_configured"]);
});
test("手动确认精确传递条件，零结果替换当前结果，不追加会话检索记录", async () => {
  const api = route();
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 200);
  const data = await response.json();
  const params = api.calls.find((c) => c[0] === "search")[1];
  assert.equal(params.keywordMatch, "all");
  assert.equal(params.searchScope, "all");
  assert.equal(params.kind, "U");
  assert.equal(params.ipcCodes.length, 0);
  assert.equal(data.searchResults.history, undefined);
  assert.equal(data.searchResults.retrieval.vector.status, "empty");
  assert(!api.calls.some((call) => call[0] === "recover"));
});

test("排除条件在首次检索、保存、翻页和降级中保持一致", async () => {
  const input = { ...strategy, excludedKeywords: ["铅酸电池", "铅酸蓄电池"] };
  for (const searchError of [undefined, new OpenSearchUnavailableError("连接超时")]) {
    const api = route({ searchError });
    const response = await api.POST(request({ strategy: input }));
    assert.equal(response.status, 200);
    const data = await response.json();
    for (const call of api.calls.filter(call => ["search", "fallback"].includes(call[0])))
      assert.deepEqual(Array.from(call[1].excludedKeywords), input.excludedKeywords);
    assert.deepEqual(data.searchResults.strategy.excludedKeywords, input.excludedKeywords);
  }
  let paged;
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async params => { paged = params; return { items: [], total: 0 }; },
      searchPatentsPostgres: async params => { paged = params; return { items: [], total: 0 }; },
    },
  });
  for (const cursor of ["next", "pg:10"]) {
    assert.equal((await page.POST(request({ strategy: input, cursor }))).status, 200);
    assert.deepEqual(Array.from(paged.excludedKeywords), input.excludedKeywords);
  }
});

test("手动关键词表达式原样执行、保存和翻页，不把 OR/NOT 当成词语或改写为同义词组", async () => {
  const keywordExpression = "(电池 AND NOT 铅酸电池) OR 电容";
  const input = { ...strategy, keywords: ["电池", "电容"], keywordExpression, excludedKeywords: [], keywordGroups: undefined };
  const api = route();
  const response = await api.POST(request({ strategy: input }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(api.calls.find(call => call[0] === "search")[1].keywordExpression, keywordExpression);
  assert.equal(data.searchResults.strategy.keywordExpression, keywordExpression);
  let query;
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": { searchPatents: async params => { query = params; return { items: [], total: 0 }; } },
  });
  assert.equal((await page.POST(request({ strategy: input, cursor: "next" }))).status, 200);
  assert.equal(query.keywordExpression, keywordExpression);
  assert.deepEqual(Array.from(query.keywords), ["电池", "电容"]);
});
test("公开号筛选独立提交并保存，分页继续精确传递号码和其他条件", async () => {
  const numberStrategy = { topic: "公开号查询", keywords: [], ipcCodes: [], docNumber: "cn 107834116 b", applicant: "企业" };
  const api = route();
  const response = await api.POST(request({ strategy: numberStrategy }));
  assert.equal(response.status, 200);
  const result = await response.json();
  const query = api.calls.find(call => call[0] === "search")[1];
  assert.equal(query.docNumber, "CN107834116B");
  assert.equal(query.keywords.length, 0);
  assert.equal(result.searchResults.strategy.docNumber, "CN107834116B");
  let paged;
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": { searchPatents: async params => { paged = params; return { items: [], total: 0 }; } },
  });
  assert.equal((await page.POST(request({ strategy: numberStrategy, cursor: "pn:10" }))).status, 200);
  assert.equal(paged.docNumber, "CN107834116B");
  assert.equal(paged.applicant, "企业");
  assert.equal(paged.cursor, "pn:10");
});

test("新工作台先完成检索再建立会话并保存结果", async () => {
  const api = route();
  assert.equal((await api.POST(request({ strategy }))).status, 200);
  assert.deepEqual(
    api.calls.map((c) => c[0]),
    ["search", "create", "save"],
  );
  assert.equal(api.calls[1][1], "owner");
  assert.equal(api.calls[1][2], "search");
});

test("申请人与申请日条件用于首次查询和结果保存，翻页时原样传递", async () => {
  const filters = { applicant: "宁德时代", appDateFrom: "2020-01-01", appDateTo: "2023-12-31", dateFrom: "2024-01-01" };
  const api = route();
  const response = await api.POST(request({ strategy: { ...strategy, ...filters } }));
  assert.equal(response.status, 200);
  const data = await response.json();
  const searched = api.calls.find((call) => call[0] === "search")[1];
  for (const [field, value] of Object.entries(filters)) {
    assert.equal(searched[field], value);
    assert.equal(data.searchResults.strategy[field], value);
  }
  let paged;
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async (params) => { paged = params; return { items: [], total: 0 }; },
    },
  });
  assert.equal((await page.POST(request({ strategy: { ...strategy, ...filters }, cursor: "next" }))).status, 200);
  for (const [field, value] of Object.entries(filters)) assert.equal(paged[field], value);
  assert.equal(paged.cursor, "next");
});

test("申请人或申请日可单独检索，非法申请日和倒置范围被拒绝", () => {
  const base = { topic: "专利筛选", keywords: [], ipcCodes: [] };
  for (const filter of [{ applicant: "宁德时代" }, { appDateFrom: "2020-01-01" }, { appDateTo: "2024-12-31" }])
    assert.equal(contracts.patentSearchStrategySchema.safeParse({ ...base, ...filter }).success, true);
  for (const filter of [{ appDateFrom: "2023-02-29" }, { appDateFrom: "2025-01-01", appDateTo: "2024-01-01" }])
    assert.equal(contracts.patentSearchStrategySchema.safeParse({ ...base, ...filter }).success, false);
});

test("SQL 分别过滤申请日与公开日，参数按文本比较且申请人被保留", async () => {
  const calls = [];
  const service = load("src/modules/patent-search/server/services/patent-search/service.ts", {
    "../../../../patents/domain/patent-number": {},
    "../../../domain/formula": {},
    "../../../../../infrastructure/database/patent-store": { getPatentPool: () => ({ connect: async () => ({
      query: async (sql, params) => { calls.push({ sql, params }); return sql.includes("COUNT(*)") ? { rows: [{ n: 0 }] } : { rows: [] }; },
      release() {},
    }) }) },
  });
  await service.searchPatents({ id, applicant: "宁德时代", appDateFrom: "2020-01-01", appDateTo: "2023-12-31", dateFrom: "2024-01-01" });
  assert.match(calls[0].sql, /pa\.name ILIKE \$2/);
  assert.match(calls[0].sql, /p\.pub_date >= \$3::text/);
  assert.match(calls[0].sql, /p\.app_date >= \$4::text/);
  assert.match(calls[0].sql, /p\.app_date <= \$5::text/);
  assert.match(calls[0].sql, /p\.app_date <> ''/);
  assert.deepEqual(Array.from(calls[1].params), [id, "%宁德时代%", "2024-01-01", "2020-01-01", "2023-12-31"]);
});
test("未知或其他人的会话不可执行检索", async () => {
  const api = route({ missing: true });
  assert.equal(
    (await api.POST(request({ conversationId: id, strategy }))).status,
    404,
  );
  assert.equal(api.calls.length, 1);
});
test("其他类型、待确认或进行中的会话不绕过原流程", async () => {
  for (const conversation of [
    { type: "qa" },
    { status: "awaiting_approval" },
    { pendingApproval: { runId: "run" } },
    { status: "active" },
  ]) {
    const api = route({ conversation });
    assert.equal(
      (await api.POST(request({ conversationId: id, strategy }))).status,
      409,
    );
    assert.equal(api.calls.length, conversation.status === "active" ? 2 : 1);
  }
});
test("僵死会话被接管后同一次请求直接检索并保留中断提示", async () => {
  const api = route({ conversation: { status: "active" }, stale: true });
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 200);
  assert.deepEqual(api.calls.map((call) => call[0]), ["read", "reclaim", "search", "save"]);
  assert.match(api.calls[3][3].lastMessagePreview, /上次请求已中断/);
});
test("活跃会话返回自动恢复提示", async () => {
  const api = route({ conversation: { status: "active" } });
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /1.5 分钟/);
  assert(!api.calls.some((call) => call[0] === "search"));
});
test("检索期间会话重新进入 active 时不覆盖新请求", async () => {
  const api = route({ conversation: { status: "active" }, stale: true, stateChanged: true });
  const response = await api.POST(request({ conversationId: id, strategy }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /状态已变化/);
});
test("无效 IPC、倒置日期和完全空的筛选条件在查询前被拒绝", async () => {
  for (const override of [
    { ipcCodes: ["错误分类"] },
    { dateFrom: "2026-01-01", dateTo: "2025-01-01" },
    { keywords: [], kind: undefined },
  ]) {
    const api = route();
    assert.equal(
      (await api.POST(request({ strategy: { ...strategy, ...override } })))
        .status,
      400,
    );
    assert.equal(api.calls.length, 0);
  }
});

test("纯日期请求允许关键词和 IPC 留空，不自动补技术条件", async () => {
  const api = route();
  const response = await api.POST(
    request({
      strategy: {
        topic: "2026年前的专利",
        keywords: [],
        ipcCodes: [],
        dateTo: "2025-12-31",
      },
    }),
  );
  assert.equal(response.status, 200);
  const params = api.calls.find((call) => call[0] === "search")[1];
  assert.equal(params.keywords.length, 0);
  assert.equal(params.ipcCodes.length, 0);
  assert.equal(params.kind, undefined);
  assert.equal(params.dateTo, "2025-12-31");
});
test("检索失败保留旧记录，不创建新会话或写入假结果", async () => {
  for (const body of [{ strategy }, { conversationId: id, strategy }]) {
    const api = route({ fail: true });
    assert.equal((await api.POST(request(body))).status, 500);
    assert(!api.calls.some((c) => c[0] === "save" || c[0] === "create"));
  }
});

test("完整检索式从工作台确认到保存、翻页均保留原式和附加筛选", async () => {
  const formula = '("电池" AND NOT "铅酸") OR (TIAB=电机 AND IPC=H02K)';
  const input = { ...strategy, keywords: [], formula, applicant: "测试企业" };
  const api = route();
  const response = await api.POST(request({ strategy: input }));
  assert.equal(response.status, 200);
  const saved = (await response.json()).searchResults.strategy;
  assert.equal(saved.formula, formula);
  assert.equal(api.calls.find(([key]) => key === "save")[3].lastMessagePreview, "已应用检索策略：" + formula);
  const first = api.calls.find(([key]) => key === "search")[1];
  assert.equal(first.formula, formula);
  assert.equal(first.traceFormulaGroups, true);
  assert.equal(first.keywords.length, 0);
  assert.equal(first.ipcCodes.length, 0);
  let next;
  const page = load("app/api/agent/patent-search/page/route.ts", {
    "@/modules/patent-search/contracts/agent": contracts,
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async (params) => { next = params; return { items: [] }; },
    },
  });
  assert.equal((await page.POST(request({ strategy: saved, cursor: "second" }))).status, 200);
  assert.equal(next.cursor, "second");
  assert.equal(next.formula, formula);
  assert.equal(next.traceFormulaGroups, true);
  assert.equal(next.applicant, "测试企业");
  assert.equal(next.kind, "U");
  assert.equal(next.searchScope, "all");
});

test("拒绝无效检索式和隐藏词表，失败不查询也不覆盖历史", async () => {
  const api = route();
  const input = { topic: "电池", keywords: [], formula: '("电池") AND H01M' };
  for (const invalid of [
    { formula: "" }, { formula: "NOT 电池" }, { formula: "电池 AND" },
    { formula: "TI=电*" }, { formula: "BAD=电池" }, { formula: "IPC=*" },
    { formula: "电".repeat(2001) }, { keywords: ["旧词"] }, { ipcCodes: ["H02K"] },
    { excludedKeywords: ["旧词"] }, { keywordExpression: "电池" },
    { keywordGroups: [{ keywords: ["旧词"], operator: "OR" }] },
  ]) {
    const response = await api.POST(request({ conversationId: id, strategy: { ...input, ...invalid } }));
    assert.equal(response.status, 400, JSON.stringify(invalid));
  }
  assert.deepEqual(api.calls, []);
  assert.equal(contracts.patentModelSearchStrategySchema.safeParse({ ...strategy, formula: input.formula }).success, false);
});
