require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    filename,
  );

const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const {
  OpenSearchError,
  createSearchRequest,
} = require("../../src/modules/patent-search/server/search/client.ts");
const {
  searchPatentVectors,
  VectorReadinessCache,
} = require("../../src/modules/patent-search/server/search/vector.ts");
const {
  searchOpenSearchPatents,
  fusePatentRanks,
} = require("../../src/modules/patent-search/server/search/search.ts");
const {
  lexicalQuery,
  filtersFor,
  containsDescription,
} = require("../../src/modules/patent-search/domain/query.ts");
const {
  parsePatentFormula,
  compilePatentFormula,
} = require("../../src/modules/patent-search/domain/formula.ts");
const {
  buildPatentIndexDocument,
  buildPatentIndexDefinitions,
  indexPatentBatch,
} = require("../../src/modules/patent-search/server/search/indexing.ts");

const config = () =>
  getPatentSearchConfig({
    OPENSEARCH_URL: "http://localhost:9200",
    PATENT_EMBEDDING_MODEL: "test-model",
    PATENT_EMBEDDING_VERSION: "test-v1",
  });

test("必要主题在OpenSearch中是独立的必选过滤，不能被any泛词放宽", () => {
  const filters = filtersFor({
    keywords: ["电池检测", "检测方法", "电池测试"],
    keywordMatch: "any",
    requiredKeywords: ["电池"],
  });
  assert.deepEqual(filters[0], {
    multi_match: {
      query: "电池",
      fields: ["title", "abstract"],
      type: "phrase",
    },
  });
});
const hit = (id, extra = {}) => ({
  _source: {
    patent_id: id,
    content_version: "v1",
    title: id,
    abstract: "摘要",
    claims_text: "液冷流道",
    app_date: "2023-01-01",
    pub_date: "2024-01-01",
    ipc_codes: ["H01M"],
    applicant: ["企业"],
    ...extra,
  },
});
const response = (hits = [], total = hits.length) => ({
  hits: { hits, total: { value: total, relation: "eq" } },
});
const mapping = {
  semantic_v1: {
    mappings: {
      properties: {
        title_abstract_vector: { type: "knn_vector", dimension: 3 },
      },
    },
  },
};
const params = { keywords: ["液冷"], sortBy: "relevance", limit: 20 };

test("排除词使用标题摘要的 NOT 短语过滤，不因说明书背景提及而剔除", () => {
  assert.deepEqual(filtersFor({ searchScope: "all", excludedKeywords: [" 铅酸电池 ", "铅酸蓄电池", "铅酸电池", ""] }), [{
    bool: { must_not: ["铅酸电池", "铅酸蓄电池"].map(query => ({
      multi_match: { query, fields: ["title", "abstract"], type: "phrase" },
    })) },
  }]);
});

test("发明专利筛选包含公开 A 和授权 B，实用新型仅包含 U", () => {
  assert.deepEqual(filtersFor({ kind: "I" }), [
    { terms: { kind: ["A", "B"] } },
  ]);
  assert.deepEqual(filtersFor({ kind: "U" }), [{ term: { kind: "U" } }]);
});

test("申请日和公开日是独立过滤条件，支持单边界并保留申请人", () => {
  assert.deepEqual(filtersFor({ applicant: "宁德时代", dateFrom: "2024-01-01", appDateFrom: "2020-01-01", appDateTo: "2023-12-31" }), [
    { match_phrase: { applicant: "宁德时代" } },
    { range: { pub_date: { gte: "2024-01-01" } } },
    { range: { app_date: { gte: "2020-01-01", lte: "2023-12-31" } } },
  ]);
  assert.deepEqual(filtersFor({ appDateTo: "2023-12-31" }), [{ range: { app_date: { lte: "2023-12-31" } } }]);
});

test("同义词 OR 与不同要素 AND 可以同时表达，遗漏词不会被分组丢弃", () => {
  const query = lexicalQuery({
    keywords: ["动力电池", "电池组", "液冷", "流道"],
    searchScope: "all",
    keywordGroups: [
      { keywords: ["动力电池", "电池组", "模型凭空增加的词"], operator: "OR" },
      { keywords: ["液冷"], operator: "AND" },
    ],
  });
  assert.equal(query.bool.must.length, 3);
  assert.equal(query.bool.must[0].bool.should.length, 2);
  assert.equal(query.bool.must[1].bool.should[0].multi_match.query, "液冷");
  assert.equal(query.bool.must[2].bool.should[0].multi_match.query, "流道");
  assert.ok(JSON.stringify(query).includes("description_text"));
  assert.ok(!JSON.stringify(query).includes("凭空增加"));
});

test("工作台完整结果游标分页超过 10000 条，申请日排序且不遗漏最后一页", async () => {
  const requests = [];
  const configValue = { ...config(), vectorEnabled: false };
  const request = async (path, body) => {
    requests.push(body);
    const from = body.search_after ? Number(body.search_after[1]) + 1 : 10000;
    return response(
      Array.from({ length: Math.min(body.size, 10015 - from) }, (_, n) => ({
        ...hit(String(from + n)),
        sort: [1700000000000, String(from + n)],
      })),
      10015,
    );
  };
  const first = await searchOpenSearchPatents(
    {
      keywords: ["液冷"],
      searchScope: "all",
      browseAll: true,
      offset: 10000,
      limit: 10,
    },
    configValue,
    { request },
  );
  assert.equal(first.items.length, 10);
  assert.equal(first.total, 10015);
  assert.equal(first.paginatedAll, true);
  assert.ok(first.nextCursor);
  assert.equal(requests[0].sort[0].app_date.order, "desc");
  assert.equal(requests[0].track_total_hits, true);
  assert.ok(JSON.stringify(requests[0].query).includes("description_text"));
  const second = await searchOpenSearchPatents(
    {
      keywords: ["液冷"],
      browseAll: true,
      cursor: first.nextCursor,
      limit: 10,
    },
    configValue,
    { request },
  );
  assert.equal(second.items.length, 5);
  assert.equal(second.items[0].id, "10010");
  assert.equal(second.items.at(-1).id, "10014");
  assert.equal(second.nextCursor, undefined);
  assert.equal(
    new Set([...first.items, ...second.items].map((item) => item.id)).size,
    15,
  );
});

test("完整结果按相关性排序并用评分游标读取下一页", async () => {
  const requests = [];
  const rows = [
    { ...hit("a"), sort: [8.5, "a"] },
    { ...hit("b"), sort: [8.5, "b"] },
    { ...hit("c"), sort: [2.1, "c"] },
  ];
  const request = async (_path, body) => {
    requests.push(body);
    const start = body.search_after
      ? rows.findIndex((row) => row.sort[1] === body.search_after[1]) + 1
      : 0;
    return response(rows.slice(start, start + body.size), rows.length);
  };
  const strategy = { keywords: ["液冷"], browseAll: true, sortBy: "relevance", limit: 2 };
  const cfg = { ...config(), vectorEnabled: false };
  const first = await searchOpenSearchPatents(strategy, cfg, { request });
  const second = await searchOpenSearchPatents({ ...strategy, cursor: first.nextCursor }, cfg, { request });
  assert.deepEqual(requests[0].sort, [{ _score: "desc" }, { patent_id: "asc" }]);
  assert.deepEqual(requests[1].search_after, [8.5, "b"]);
  assert.ok(requests[0].query.bool.should[0].bool.must.length);
  assert.deepEqual([...first.items, ...second.items].map((item) => item.id), ["a", "b", "c"]);
  assert.equal(second.nextCursor, undefined);
  assert.equal(first.total, 3);
});

test("逐特征检索合并匹配条件，保留完整总数并使用相关性游标翻页", async () => {
  const { searchKeywordFeaturePage } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
  const requests = [];
  const request = async (_path, body) => {
    requests.push(body);
    const start = body.search_after ? Number(body.search_after[1]) + 1 : 0;
    return response(Array.from({ length: body.size }, (_, i) => ({
      ...hit(String(start + i)),
      sort: [10000 - start - i, String(start + i)],
    })), 10081);
  };
  const plan = { routes: [
    { id: "feature-F1", keywords: ["喷枪"], ipcCodes: [] },
    { id: "feature-F2", keywords: ["机械手"], ipcCodes: ["B25J"], searchMode: "keywords_ipc" },
  ] };
  const first = await searchKeywordFeaturePage(plan, undefined, { config: config(), request });
  const next = await searchKeywordFeaturePage(plan, first.nextCursor, { config: config(), request });
  assert.equal(first.total, 10081);
  assert.equal(first.items.length, 20);
  assert.equal(next.items[0].id, "20");
  assert.deepEqual(requests[1].search_after, [9981, "19"]);
  assert.deepEqual(requests[0].sort, [{ _score: "desc" }, { patent_id: "asc" }]);
  assert.equal(requests[0].track_total_hits, true);
  const combined = requests[0].query.bool.should[0].bool.must[0].bool;
  assert.equal(combined.minimum_should_match, 1);
  assert.equal(combined.should.length, 2);
  assert.deepEqual(combined.should.map(item => item.bool._name), ["feature-route:0", "feature-route:1"]);
  assert.ok(!("retrievalRouteIds" in first.items[0]), "引擎未返回命中路线时不猜测来源");
  assert.match(JSON.stringify(combined.should[1]), /B25J/);
  assert.doesNotMatch(JSON.stringify(combined.should[0]), /B25J/);
});

test("筛选逐特征检索路线在后端取并集、排序和全量翻页，只返回本次实际命中的原始 ID", async () => {
  const { searchKeywordFeaturePage } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
  const plan = { routes: [
    { id: "feature-F1", keywords: ["未选关键词"], ipcCodes: [] },
    { id: "lexical", keywords: ["暂存关键词"], ipcCodes: ["B25J"], searchMode: "ipc" },
    { id: "route:温度", keywords: ["未采用原词"], ipcCodes: [], formulaMode: "manual",
      formula: '("传感器" OR "测温") AND NOT "机械手"' },
  ] };
  const calls = [];
  const request = async (_path, body) => {
    calls.push(body);
    const start = body.search_after ? Number(body.search_after[1]) + 1 : 0;
    return response(Array.from({ length: body.size }, (_, i) => ({
      ...hit(String(start + i)),
      sort: [20000 - start - i, String(start + i)],
      matched_queries: i === 0 ? ["feature-route:2", "lexical", "feature-route:1", "feature-route:2"]
        : i === 1 ? ["feature-route:2"] : ["lexical", "feature-route:0", "formula-group:1", "unknown"],
    })), 10085);
  };
  const deps = { config: config(), request, routeIds: ["route:温度", "lexical", "lexical"] };
  for (const routeIds of [[], ["unknown"], ["lexical", "unknown"]]) {
    await assert.rejects(searchKeywordFeaturePage(plan, undefined, { ...deps, routeIds }), /有效的检索路线/);
  }
  assert.equal(calls.length, 0);
  const first = await searchKeywordFeaturePage(plan, undefined, deps);
  const next = await searchKeywordFeaturePage(plan, first.nextCursor, deps);
  assert.equal(calls.length, 2);
  assert.equal(first.total, 10085);
  assert.equal(first.items.length, 20);
  assert.equal(next.items[0].id, "20");
  assert.deepEqual(calls[1].search_after, [19981, "19"]);
  assert.deepEqual(calls[0].sort, [{ _score: "desc" }, { patent_id: "asc" }]);
  assert.equal(calls[0].track_total_hits, true);
  for (const body of calls) {
    const union = body.query.bool.should[0].bool.must[0].bool;
    assert.equal(union.minimum_should_match, 1);
    assert.deepEqual(union.should.map(item => item.bool._name), ["feature-route:1", "feature-route:2"]);
    assert.deepEqual(union.should[0].bool.must, [{ prefix: { ipc_codes: "B25J" } }]);
    assert.match(JSON.stringify(union.should[1]), /传感器.*测温.*must_not.*机械手/);
    assert.doesNotMatch(JSON.stringify(union), /未选关键词|暂存关键词|未采用原词/);
  }
  for (const page of [first, next]) {
    assert.deepEqual(page.items[0].retrievalRouteIds, ["lexical", "route:温度"]);
    assert.deepEqual(page.items[1].retrievalRouteIds, ["route:温度"]);
    assert.ok(!("retrievalRouteIds" in page.items[2]));
  }
});

test("手动组合式仅标注独立外层并集，保留原有字段、范围、布尔树和打分次数", async () => {
  const formula = '(("液冷" OR "水冷") AND NOT "风冷") OR (IPC=H01M AND TI=电池) OR (CPC=H01M OR AB=散热)';
  for (const browseAll of [false, true]) {
    const params = { formula, browseAll, traceFormulaGroups: true, sortBy: "relevance",
      searchScope: browseAll ? "all" : "title_abstract", applicant: "测试公司" };
    let body;
    const result = await searchOpenSearchPatents(params, config(), {
      request: async (_, search) => {
        body = search;
        return response([
          { ...hit("a"), matched_queries: ["formula-group:2", "lexical", "formula-group:0", "formula-group:2"] },
          { ...hit("b"), matched_queries: ["formula-group:1"] },
          { ...hit("c"), matched_queries: ["formula-group:3", "feature-route:0", "lexical"] },
          hit("d"),
        ]);
      },
    });
    const names = [];
    function original(node) {
      if (node.bool._name) {
        names.push(node.bool._name);
        assert.equal(node.bool.must.length, 1);
        return node.bool.must[0];
      }
      return { bool: { ...node.bool, should: node.bool.should.map(original) } };
    }
    const traced = browseAll ? body.query.bool.should[0].bool.must[0] : body.query.bool.must[0];
    assert.deepEqual(original(traced), lexicalQuery(params));
    assert.deepEqual(body.query.bool.filter, filtersFor(params));
    assert.deepEqual(names, ["formula-group:0", "formula-group:1", "formula-group:2"]);
    assert.equal(JSON.stringify(body.query).match(/"_name"/g).length, browseAll ? 4 : 3);
    assert.deepEqual(result.items.map(item => item.retrievalRouteIds), [
      ["formula-group:0", "formula-group:2"], ["formula-group:1"], undefined, undefined,
    ]);
  }
});

test("未启用手动式归因、组间为 AND 或只有同义词组时使用原查询，不接收未知来源", async () => {
  for (const params of [
    { formula: "(液冷) OR (水冷)" },
    { formula: "(液冷) AND (H01M)", traceFormulaGroups: true },
    { formula: "(液冷 OR 水冷)", traceFormulaGroups: true },
    { formula: "(液冷 OR 水冷) AND NOT 风冷", traceFormulaGroups: true },
  ]) {
    const result = await searchOpenSearchPatents(params, config(), {
      request: async (_, body) => {
        assert.deepEqual(body.query.bool.must, [lexicalQuery(params)]);
        return response([{ ...hit("a"), matched_queries: ["formula-group:0", "lexical"] }]);
      },
    });
    assert.ok(!("retrievalRouteIds" in result.items[0]));
  }
});

test("完整分页拒绝损坏的游标", async () => {
  await assert.rejects(
    searchOpenSearchPatents(
      { keywords: ["液冷"], browseAll: true, cursor: "broken" },
      { ...config(), vectorEnabled: false },
      { request: async () => response() },
    ),
    /分页游标无效/,
  );
});

test("未配置 OpenSearch 不改变旧后端；向量通道在配置后默认启用", () => {
  assert.equal(getPatentSearchConfig({}), null);
  assert.equal(config().vectorEnabled, true);
  assert.equal(
    getPatentSearchConfig({
      OPENSEARCH_URL: "http://localhost:9200",
      PATENT_VECTOR_SEARCH_ENABLED: "false",
    }).vectorEnabled,
    false,
  );
  assert.throws(() =>
    getPatentSearchConfig({
      OPENSEARCH_URL: "http://user:secret@localhost:9200",
    }),
  );
});

test("单索引配置支持别名，拒绝误用旧双索引配置及文本向量名称冲突", () => {
  assert.equal(config().textIndex, "patents_text");
  assert.equal(
    getPatentSearchConfig({
      OPENSEARCH_URL: "http://localhost:9200",
      OPENSEARCH_TEXT_INDEX: "patents_text_v2",
    }).textIndex,
    "patents_text_v2",
  );
  assert.throws(
    () =>
      getPatentSearchConfig({
        OPENSEARCH_URL: "http://localhost:9200",
        OPENSEARCH_CORE_INDEX: "patents_core",
      }),
    /迁移/,
  );
  assert.throws(
    () =>
      getPatentSearchConfig({
        OPENSEARCH_URL: "http://localhost:9200",
        OPENSEARCH_TEXT_INDEX: "same",
        OPENSEARCH_SEMANTIC_INDEX: "same",
      }),
    /不同名称/,
  );
});

for (const state of ["missing_index", "missing_field", "empty"]) {
  test(`${state}：向量结果为空，不调用 Embedding，关键词正常返回`, async () => {
    let embeds = 0;
    const request = async (path, body) => {
      if (path.endsWith("/_mapping")) {
        if (state === "missing_index")
          throw new OpenSearchError(404, "index_not_found_exception");
        return state === "missing_field"
          ? { semantic_v1: { mappings: { properties: {} } } }
          : mapping;
      }
      if (body._source === false) return response();
      assert.ok(JSON.stringify(body.query).includes("claims_text"));
      return response([hit("a")], 100);
    };
    const result = await searchOpenSearchPatents(params, config(), {
      request,
      embed: async () => {
        embeds++;
        return [1, 0, 0];
      },
      readinessCache: new VectorReadinessCache(),
    });
    assert.equal(embeds, 0);
    assert.equal(result.retrieval.vector.status, state);
    assert.equal(result.retrieval.vector.count, 0);
    assert.deepEqual(
      result.items.map((item) => item.id),
      ["a"],
    );
    assert.deepEqual(result.items[0].matchSources, ["keyword"]);
    assert.equal(result.total, 100);
    assert.equal(result.totalIsExact, true);
  });
}

test("按语义补充筛选时先限定已核验的候选，再统计和分页", async () => {
  let page;
  const result = await searchOpenSearchPatents({ ...params, browseAll: true, semanticOnly: true, applicant: "企业" }, config(), {
    request: async (path, body) => {
      if (path.endsWith("/_mapping")) return mapping;
      if (body._source === false) return response([{}]);
      if (body.query.knn) return response([hit("a"), hit("b")]);
      if (!body.track_total_hits) return response([hit("a"), hit("b", { content_version: "expired" })]);
      page = body;
      return response([{ ...hit("a"), matched_queries: ["lexical"] }]);
    },
    embed: async () => [1, 0, 0],
    readinessCache: new VectorReadinessCache(),
  });
  assert.deepEqual(page.query.bool.filter, [...filtersFor({ applicant: "企业" }), { terms: { patent_id: ["a"] } }]);
  assert.equal(result.total, 1);
  assert.deepEqual(result.items[0].matchSources, ["keyword", "semantic"]);
});

test("查询向量、筛选条件、候选回查、RRF 与去重接入正常流程", async () => {
  const current = {
    ...params,
    ipcCodes: ["h01m 10/00 (2023.01)"],
    applicant: "企业",
    kind: "U",
    dateFrom: "2020-01-01",
    dateTo: "2025-12-31",
    appDateFrom: "2019-01-01",
    appDateTo: "2022-12-31",
    excludedKeywords: ["铅酸电池"],
  };
  let embedded = "";
  let knnCalled = false;
  const request = async (path, body) => {
    if (path.endsWith("/_mapping")) return mapping;
    if (body._source === false) {
      assert.ok(JSON.stringify(body).includes("embedding_model_version"));
      return response([{}]);
    }
    if (body.query.knn) {
      knnCalled = true;
      assert.equal(path, "semantic_v1/_search");
      const clause = body.query.knn.title_abstract_vector;
      assert.deepEqual(clause.vector, [1, 0, 0]);
      assert.deepEqual(
        clause.filter.bool.filter.slice(0, -1),
        filtersFor({ ...current, appDateFrom: undefined, appDateTo: undefined, excludedKeywords: undefined }),
      );
      return response([hit("b"), hit("a"), hit("b")]);
    }
    if (body.query.bool.filter.some((entry) => entry.terms)) {
      assert.deepEqual(
        body.query.bool.filter.slice(0, -1),
        filtersFor(current),
      );
      return response([
        { ...hit("a"), matched_queries: ["lexical"] },
        hit("b"),
      ]);
    }
    assert.equal(body.track_total_hits, 10000);
    assert.deepEqual(body.query.bool.filter, filtersFor(current));
    return response([hit("a")]);
  };
  const result = await searchOpenSearchPatents(current, config(), {
    request,
    embed: async (text) => {
      embedded = text;
      return [1, 0, 0];
    },
    readinessCache: new VectorReadinessCache(),
  });
  assert.equal(embedded, "液冷");
  assert.equal(knnCalled, true);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, "a");
  assert.deepEqual(result.items[0].matchSources, ["keyword", "semantic"]);
  assert.deepEqual(result.items[1].matchSources, ["semantic"]);
  assert.equal(result.totalIsExact, false);
});

test("全部关键词在向量候选回查中仍然必须满足", async () => {
  let validated = false;
  const current = {
    ...params,
    keywordMatch: "all",
    keywords: ["电池", "液冷"],
  };
  const result = await searchOpenSearchPatents(current, config(), {
    readinessCache: new VectorReadinessCache(),
    embed: async () => [1, 0, 0],
    request: async (path, body) => {
      if (path.endsWith("/_mapping")) return mapping;
      if (body._source === false) return response([{}]);
      if (body.query.knn) return response([hit("stale")]);
      if (body.query.bool.filter.some((entry) => entry.terms)) {
        validated = true;
        assert.deepEqual(body.query.bool.must, [lexicalQuery(current)]);
        return response();
      }
      return response([hit("a")]);
    },
  });
  assert.equal(validated, true);
  assert.deepEqual(
    result.items.map((item) => item.id),
    ["a"],
  );
  assert.equal(result.retrieval.vector.count, 0);
});

test("人工 OR/NOT 表达式也约束语义候选，不能由向量召回绕过排除条件", async () => {
  const current = { ...params, keywords: ["电池"], keywordMatch: "any", keywordExpression: "电池 AND NOT 铅酸电池" };
  let checked = false;
  const result = await searchOpenSearchPatents(current, config(), {
    readinessCache: new VectorReadinessCache(),
    embed: async text => { assert.equal(text, "电池"); return [1, 0, 0]; },
    request: async (path, body) => {
      if (path.endsWith("/_mapping")) return mapping;
      if (body._source === false) return response([{}]);
      if (body.query.knn) return response([hit("excluded")]);
      if (body.query.bool.filter.some(entry => entry.terms)) {
        checked = true;
        assert.deepEqual(body.query.bool.must, [lexicalQuery(current)]);
        assert.equal(body.query.bool.must[0].bool.must[1].bool.must_not[0].multi_match.query, "铅酸电池");
        return response();
      }
      return response([hit("permitted")]);
    },
  });
  assert.equal(checked, true);
  assert.deepEqual(result.items.map(item => item.id), ["permitted"]);
  assert.equal(result.retrieval.vector.count, 0);
});

test("纯向量召回也能成为最终结果", async () => {
  const result = await searchOpenSearchPatents(params, config(), {
    readinessCache: new VectorReadinessCache(),
    embed: async () => [1, 0, 0],
    request: async (path, body) => {
      if (path.endsWith("/_mapping")) return mapping;
      if (body._source === false) return response([{}]);
      if (body.query.knn || body.query.bool.filter.some((entry) => entry.terms))
        return response([hit("b")]);
      return response();
    },
  });
  assert.equal(result.items[0].id, "b");
  assert.deepEqual(result.items[0].matchSources, ["semantic"]);
});

for (const kind of ["authentication", "dimension", "network"]) {
  test(`${kind} 失败被标记为错误，不伪装成无向量，关键词仍然可用`, async () => {
    const result = await searchOpenSearchPatents(params, config(), {
      readinessCache: new VectorReadinessCache(),
      embed: async () => (kind === "dimension" ? [1, 0] : [1, 0, 0]),
      request: async (path, body) => {
        if (path.endsWith("/_mapping")) {
          if (kind === "authentication")
            throw new OpenSearchError(403, "security_exception");
          if (kind === "network") throw new Error("connection failed");
          return mapping;
        }
        if (body._source === false) return response([{}]);
        assert.equal(body.query.knn, undefined);
        return response([hit("a")]);
      },
    });
    assert.equal(result.retrieval.vector.status, "error");
    assert.equal(result.retrieval.warnings.length, 1);
    assert.equal(result.items[0].id, "a");
  });
}

test("核心索引错误不能静默回退 PostgreSQL 或伪装成空结果", async () => {
  await assert.rejects(
    searchOpenSearchPatents(params, config(), {
      readinessCache: new VectorReadinessCache(),
      request: async () => {
        throw new OpenSearchError(404, "index_not_found_exception");
      },
    }),
    /OpenSearch/,
  );
});

test("向量开关关闭或布尔检索式无需查询向量与 Embedding", async () => {
  const fail = async () => {
    throw new Error("不应请求向量服务");
  };
  for (const [current, cfg, status] of [
    [params, { ...config(), vectorEnabled: false }, "disabled"],
    [{ formula: "TIAB=电池 AND NOT CL=铅酸" }, config(), "skipped"],
  ]) {
    assert.deepEqual(
      await searchPatentVectors(
        current,
        cfg,
        fail,
        fail,
        new VectorReadinessCache(),
      ),
      { status, ids: [] },
    );
  }
});

test("空数据检查短期缓存，过期后自动重新发现已导入的向量", async () => {
  const cache = new VectorReadinessCache();
  let reads = 0;
  let hasVectors = false;
  let embeds = 0;
  const request = async (path, body) => {
    if (path.endsWith("/_mapping")) {
      reads++;
      return mapping;
    }
    return body._source === false && hasVectors ? response([{}]) : response();
  };
  const embed = async () => {
    embeds++;
    return [1, 0, 0];
  };
  const clock = Date.now;
  let now = clock();
  Date.now = () => now;
  try {
    const cfg = { ...config(), readinessTtlMs: 1000 };
    assert.equal(
      (await searchPatentVectors(params, cfg, request, embed, cache)).status,
      "empty",
    );
    hasVectors = true;
    assert.equal(
      (await searchPatentVectors(params, cfg, request, embed, cache)).status,
      "empty",
    );
    assert.equal(reads, 1);
    assert.equal(embeds, 0);
    now += 1001;
    assert.equal(
      (await searchPatentVectors(params, cfg, request, embed, cache)).status,
      "ready",
    );
    assert.equal(reads, 2);
    assert.equal(embeds, 1);
  } finally {
    Date.now = clock;
  }
});

test("过期向量即使命中过滤条件也不能参与最终结果", async () => {
  const result = await searchOpenSearchPatents(params, config(), {
    readinessCache: new VectorReadinessCache(),
    embed: async () => [1, 0, 0],
    request: async (path, body) => {
      if (path.endsWith("/_mapping")) return mapping;
      if (body._source === false) return response([{}]);
      if (body.query.knn)
        return response([hit("old", { content_version: "v0" })]);
      if (body.query.bool.filter.some((entry) => entry.terms))
        return response([hit("old", { content_version: "v1" })]);
      return response([hit("a")]);
    },
  });
  assert.deepEqual(
    result.items.map((item) => item.id),
    ["a"],
  );
  assert.equal(result.retrieval.vector.count, 0);
});

test("索引别名含未映射向量的分片时，只查询具备向量字段的具体索引", async () => {
  const paths = [];
  await searchPatentVectors(
    params,
    config(),
    async (path, body) => {
      paths.push(path);
      if (path.endsWith("/_mapping"))
        return { ...mapping, old_index: { mappings: { properties: {} } } };
      return body._source === false ? response([{}]) : response();
    },
    async () => [1, 0, 0],
    new VectorReadinessCache(),
  );
  assert.ok(paths.slice(1).every((path) => path === "semantic_v1/_search"));
});

test("关键词条目为短语，any/all 在字段之间保持或/且语义", () => {
  const any = lexicalQuery({ keywords: ["电池", "液冷流道"] });
  const all = lexicalQuery({
    keywords: ["电池", "液冷流道"],
    keywordMatch: "all",
  });
  assert.equal(any.bool.minimum_should_match, 1);
  assert.equal(all.bool.must.length, 2);
  assert.ok(
    all.bool.must.every((entry) =>
      entry.multi_match.fields.includes("claims_text^2"),
    ),
  );
  assert.ok(
    !JSON.stringify(
      lexicalQuery({ keywords: ["电池"], searchScope: "title_abstract" }),
    ).includes("claims_text"),
  );
});

test("所有范围及 DESC 检索式共用单个文本索引，只高亮已保存的标题摘要", async () => {
  for (const current of [
    params,
    { ...params, searchScope: "title_abstract" },
    { ...params, searchScope: "all" },
    { formula: "DESC=流道 AND CL=电池" },
  ]) {
    const result = await searchOpenSearchPatents(
      current,
      { ...config(), vectorEnabled: false },
      {
        request: async (path, body) => {
          assert.equal(path, "patents_text/_search");
          assert.deepEqual(Object.keys(body.highlight.fields), [
            "title",
            "abstract",
          ]);
          return response([hit("a")]);
        },
      },
    );
    assert.equal(result.items[0].id, "a");
  }
});

test("SQL 与 OpenSearch 布尔解析共用语法，不改变 AND/OR/NOT 优先级", () => {
  const tree = parsePatentFormula("TIAB=电池 OR (CL=液冷 AND NOT DESC=铅酸)");
  assert.equal(tree.type, "or");
  assert.equal(tree.right.type, "and");
  assert.equal(containsDescription(tree), true);
  const values = [];
  const sql = compilePatentFormula('TIAB="电池" AND IPC=H01M', values);
  assert.ok(sql.includes(" AND "));
  assert.deepEqual(values, ["%电池%", "H01M%"]);
  assert.throws(() => parsePatentFormula("TI=电池 AND"));
  assert.throws(() => compilePatentFormula("CL=电池", []), /OpenSearch/);
});

test("RRF 按专利去重，不因同一通道重复文档重复加分", () => {
  assert.deepEqual(fusePatentRanks([["a", "a", "b"], ["b"]]), ["b", "a"]);
});

test("索引文档提取全文，日期独立保存，权利要求和说明书不向量化", () => {
  const row = {
    id: "a",
    title: "电池",
    claims: [{ text: "一种电池" }, { text: "液冷流道" }],
    description: { embodiment: "实施例正文" },
    ipc_codes: ["h01m 10/00 (2023.01)"],
    app_date: "20230102",
    pub_date: null,
    grant_date: "2024-03-22",
  };
  const document = buildPatentIndexDocument(row);
  assert.equal(document.claims_text, "一种电池\n液冷流道");
  assert.equal(document.app_date, "2023-01-02");
  assert.equal(document.pub_date, undefined);
  assert.equal(document.grant_date, "2024-03-22");
  assert.equal(document.description_text, "实施例正文");
  assert.deepEqual(document.ipc_codes, ["H01M10/00"]);
  assert.ok(!JSON.stringify(document).includes("vector"));
  const definitions = buildPatentIndexDefinitions(config());
  assert.deepEqual(Object.keys(definitions), ["patents_text"]);
  assert.deepEqual(definitions.patents_text.mappings._source.excludes, [
    "claims_text",
    "description_text",
  ]);
  assert.equal(
    definitions.patents_text.mappings.properties.claims_text.analyzer,
    "cjk",
  );
  assert.equal(
    definitions.patents_text.mappings.properties.description_text.analyzer,
    "cjk",
  );
  assert.equal(definitions.patents_semantic, undefined);
  const semantic = buildPatentIndexDefinitions(config(), 3).patents_semantic;
  assert.equal(semantic.settings["index.knn"], true);
  assert.equal(semantic.mappings.properties.title_abstract_vector.dimension, 3);
});

test("批量写入每篇仅写一个文本索引文档，正文仍完整送入倒排，检查部分失败", async () => {
  let lines;
  assert.deepEqual(
    await indexPatentBatch(
      [{ id: "a", claims: ["权利要求"], description: "说明书" }],
      config(),
      async (path, body) => {
        assert.equal(path, "_bulk");
        lines = body.trim().split("\n").map(JSON.parse);
        return { errors: false };
      },
    ),
    { indexed: 1 },
  );
  assert.equal(lines.length, 2);
  assert.equal(lines[0].index._id, "a");
  assert.equal(lines[0].index._index, "patents_text");
  assert.equal(lines[1].claims_text, "权利要求");
  assert.equal(lines[1].description_text, "说明书");
  await assert.rejects(
    indexPatentBatch([{ id: "a" }], config(), async () => ({ errors: true })),
    /部分失败/,
  );
});

test("HTTP 客户端区分索引缺失、认证异常与部分分片失败", async () => {
  const original = global.fetch;
  try {
    const request = createSearchRequest(config());
    global.fetch = async () =>
      Response.json(
        { error: { type: "index_not_found_exception" } },
        { status: 404 },
      );
    await assert.rejects(
      request("patents_semantic/_mapping"),
      (error) =>
        error.status === 404 && error.errorType === "index_not_found_exception",
    );
    global.fetch = async () => Response.json({ _shards: { failed: 1 } });
    await assert.rejects(request("patents_text/_search", {}), /失败分片/);
    global.fetch = async () => Response.json({ timed_out: true });
    await assert.rejects(request("patents_text/_search", {}), /超时/);
  } finally {
    global.fetch = original;
  }
});

test("明确日期排序仍按公开日排列，空日期最后", async () => {
  const result = await searchOpenSearchPatents(
    { ...params, sortBy: "pub_date_asc" },
    config(),
    {
      readinessCache: new VectorReadinessCache(),
      embed: async () => [1, 0, 0],
      request: async (path, body) => {
        if (path.endsWith("/_mapping")) return mapping;
        if (body._source === false) return response([{}]);
        if (body.query.knn) return response([hit("b"), hit("c")]);
        if (body.query.bool.filter.some((entry) => entry.terms))
          return response([
            hit("b", { pub_date: "2020-01-01" }),
            hit("c", { pub_date: "" }),
          ]);
        return response([hit("a")]);
      },
    },
  );
  assert.deepEqual(
    result.items.map((item) => item.id),
    ["b", "a", "c"],
  );
  assert.equal(result.total, 3);
});

test("批量写入按字节拆分大正文，保留每篇文献的完整内容", async () => {
  const batches = [];
  const body = "x".repeat(5 * 1024 * 1024);
  await indexPatentBatch(
    [
      { id: "a", description: body },
      { id: "b", description: body },
    ],
    config(),
    async (path, payload) => {
      batches.push(payload.trim().split("\n").map(JSON.parse));
      return { errors: false };
    },
  );
  assert.equal(batches.length, 2);
  assert.deepEqual(
    batches.map((b) => b[0].index._id),
    ["a", "b"],
  );
  assert.ok(batches.every((b) => b[1].description_text.length === body.length));
});

test("传入未中止的任务信号也必须保留请求超时", async () => {
  const previous = global.fetch;
  const keepAlive = setTimeout(() => {}, 200);
  try {
    global.fetch = async (_url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(options.signal.reason),
          { once: true },
        );
      });
    const request = createSearchRequest(
      { ...config(), timeoutMs: 25 },
      new AbortController().signal,
    );
    await assert.rejects(request("patents_text/_mapping"), /timeout|Timeout/i);
  } finally {
    clearTimeout(keepAlive);
    global.fetch = previous;
  }
});

test("仅 OpenSearch 连接故障、超时和网关不可用标记为可降级", async () => {
  const { OpenSearchUnavailableError } = require("../../src/modules/patent-search/server/search/client.ts");
  const previous = global.fetch;
  try {
    for (const failure of [
      new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }),
      Object.assign(new Error("timeout"), { name: "TimeoutError" }),
    ]) {
      global.fetch = async () => { throw failure; };
      await assert.rejects(createSearchRequest(config())("patents/_search"), OpenSearchUnavailableError);
    }
    global.fetch = async () => new Response("{}", { status: 503 });
    await assert.rejects(createSearchRequest(config())("patents/_search"), OpenSearchUnavailableError);
    global.fetch = async () => new Response(JSON.stringify({ error: { type: "security_exception" } }), { status: 403 });
    await assert.rejects(createSearchRequest(config())("patents/_search"), (error) => error instanceof OpenSearchError && !(error instanceof OpenSearchUnavailableError));
    const controller = new AbortController();
    controller.abort();
    global.fetch = async (_url, options) => { options.signal.throwIfAborted(); };
    await assert.rejects(createSearchRequest(config(), controller.signal)("patents/_search"), (error) => error.name === "AbortError" && !(error instanceof OpenSearchUnavailableError));
  } finally { global.fetch = previous; }
});
