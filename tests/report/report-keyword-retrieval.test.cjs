require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { retrieveKeywordFeature } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
const { retrieveReportFeatures } = require("../../src/modules/report/server/feature-search.ts");
const { getReportFeatureRetrievalMode } = require("../../src/modules/report/server/feature-retrieval-mode.ts");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { OpenSearchUnavailableError, OpenSearchError } = require("../../src/modules/patent-search/server/search/client.ts");
const config = getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200" });
const route = { id: "feature-F1", featureId: "F1", purpose: "SEMANTIC", label: "F1", keywords: ["液冷板", "冷却板", "温度传感器"], keywordGroups: [{ keywords: ["液冷板", "冷却板"], operator: "OR" }, { keywords: ["温度传感器"], operator: "AND" }], keywordMatch: "all", ipcCodes: ["H01M"], semanticQuery: "电池液冷温控机制" };
const state = () => ({ reportId: "test", status: "active", disclosure: {}, retrievalPlan: { mode: "feature-semantic", features: [{ id: "F1", text: "电池液冷温控机制" }], routes: [route] } });
const patent = (id, docNumber = `CN${id}A`) => ({ id, docNumber, kind: "A", title: "液冷板", abstract: "温度控制", pubDate: "", appDate: "", applicant: "", ipcCodes: [] });

test("报告默认混合检索，保留显式关键词模式，非法值明确报错", () => {
  assert.equal(getReportFeatureRetrievalMode({}), "hybrid");
  assert.equal(getReportFeatureRetrievalMode({ REPORT_FEATURE_RETRIEVAL_MODE: "keyword" }), "keyword");
  assert.equal(getReportFeatureRetrievalMode({ REPORT_FEATURE_RETRIEVAL_MODE: "hybrid" }), "hybrid");
  assert.throws(() => getReportFeatureRetrievalMode({ REPORT_FEATURE_RETRIEVAL_MODE: "invalid" }), /只支持/);
});

test("关键词仅查询文本索引，遵守同义OR组、独立AND词及IPC条件", async () => {
  const requests = [];
  const result = await retrieveKeywordFeature({ ...route, searchMode: "keywords_ipc" }, 20, { config, request: async (path, body) => {
    requests.push({ path, body });
    return { hits: { hits: [{ _source: { patent_id: "1", doc_number: "CN1A", title: "液冷装置" } }] } };
  } });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "patents_text/_search");
  const query = requests[0].body.query;
  assert.equal(query.bool.must[0].bool.must.length, 2);
  assert.equal(query.bool.must[0].bool.must[0].bool.should.length, 2);
  assert.equal(query.bool.filter[0].bool.should[0].prefix.ipc_codes, "H01M");
  assert.match(JSON.stringify(query), /title\^4.*abstract\^2.*claims_text\^2/);
  assert.match(JSON.stringify(query), /description_text/);
  assert.doesNotMatch(JSON.stringify(query), /knn|embedding|电池液冷温控机制/);
  assert.deepEqual(result.items[0].matchSources, ["keyword"]);
});

test("关键词模式完全不调用语义通道，索引未配置与真实零命中明确区分", async () => {
  let semanticCalls = 0;
  const result = await retrieveReportFeatures(state(), { mode: "keyword", fulltext: false,
    keyword: async () => ({ items: [patent("1")], status: "ready" }),
    semantic: async () => { semanticCalls++; throw new Error("不得调用"); },
  });
  assert.equal(semanticCalls, 0);
  assert.equal(result.retrievalPlan.retrievalMethod, "keyword");
  assert.equal(result.searchResult.items.length, 1);
  assert.equal(result.retrievalRounds.length, 1);
  assert.ok(result.retrievalRounds[0].routeId.endsWith(":keyword"));
  assert.deepEqual(result.retrievalWarnings, []);
  const unavailable = await retrieveKeywordFeature(route, 20, { config: null });
  assert.equal(unavailable.status, "unavailable");
  assert.match(unavailable.reason, /OpenSearch/);
  const empty = await retrieveKeywordFeature(route, 20, { config, request: async () => ({ hits: { hits: [] } }) });
  assert.equal(empty.status, "ready"); assert.equal(empty.items.length, 0);
});

test("历史any配置也按首轮全文AND执行，不会退回任一关键词命中", async () => {
  let query;
  await retrieveKeywordFeature({ ...route, keywordMatch: "any", keywordGroups: undefined, keywordQuery: undefined }, 20, { config, request: async (_path, body) => {
    query = body.query; return { hits: { hits: [] } };
  } });
  assert.equal(query.bool.must[0].bool.must.length, 3);
  assert.match(JSON.stringify(query), /description_text/);
});

test("首轮全文检索结束后才进行向量补充，同一公开号跨通道去重且不重复计数", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const started = [];
  const running = retrieveReportFeatures(state(), { mode: "hybrid", fulltext: false,
    keyword: async () => { started.push("keyword"); await gate; return { items: [patent("1"), patent("2")], status: "ready" }; },
    semantic: async () => { started.push("semantic"); await gate; return { items: [patent("other", "CN1A"), patent("3")], status: "ready" }; },
  });
  try { assert.deepEqual(started, ["keyword"]); } finally { release(); }
  const result = await running;
  assert.deepEqual(started, ["keyword", "semantic"]);
  assert.equal(result.retrievalPlan.retrievalMethod, "hybrid");
  assert.equal(result.retrievalCandidateCount, 3);
  assert.equal(result.searchResult.items[0].retrievalRouteIds.length, 2);
  assert.equal(result.searchResult.items[0].retrievalMatchedFeatureCount, 1);
  assert.ok(result.retrievalRounds.every(round => round.status === "completed"));
});

test("混合模式任一通道失败均保留另一通道结果，且保留失败记录", async () => {
  for (const broken of ["keyword", "semantic"]) {
    const result = await retrieveReportFeatures(state(), { mode: "hybrid", fulltext: false,
      keyword: async () => { if (broken === "keyword") throw new Error("关键词服务故障"); return { items: [patent("1")], status: "ready" }; },
      semantic: async () => { if (broken === "semantic") throw new Error("向量服务故障"); return { items: [patent("2")], status: "ready" }; },
    });
    assert.equal(result.searchResult.items.length, 1);
    assert.equal(result.retrievalRounds.filter(round => round.status === "failed").length, 1);
    assert.ok(result.retrievalRounds.find(round => round.status === "failed").routeId.endsWith(`:${broken}`));
    assert.equal(result.retrievalWarnings.length, 1);
  }
});

test("两轮检索各自最多并发两项，首轮单项失败不阻断后续向量补充", async () => {
  const input = state();
  input.retrievalPlan.routes = [1, 2, 3].map(n => ({ ...route, id: `feature-F${n}`, featureId: `F${n}` }));
  let active = 0, peak = 0, completed = 0;
  const run = async (channel, id) => {
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      if (channel === "keyword" && id === "F2") throw new Error("模拟单条查询失败");
      return { items: [patent(`${channel}-${id}`)], status: "ready" };
    } finally { active--; completed++; }
  };
  const result = await retrieveReportFeatures(input, {
    mode: "hybrid",
    keyword: r => run("keyword", r.featureId),
    semantic: () => run("semantic", "shared"),
  });
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.equal(completed, 6);
  assert.equal(result.retrievalRounds.length, 6);
  assert.equal(result.retrievalRounds.filter(r => r.status === "failed").length, 1);
  assert.ok(result.searchResult.items.length > 0);
});

test("连接失败、索引缺失和认证失败返回可操作提示，不暴露底层异常原文", async () => {
  for (const [error, expected] of [
    [new OpenSearchUnavailableError("OpenSearch 连接不可用"), /数据盘是否已连接/],
    [new OpenSearchError(404, "index_not_found_exception"), /索引不存在/],
    [new OpenSearchError(403, "security_exception"), /认证或权限不足/],
    [new Error("sensitive-secret-example"), /服务日志/],
  ]) {
    const result = await retrieveReportFeatures(state(), { mode: "keyword", keyword: async () => { throw error; } });
    assert.match(result.retrievalWarnings[0], expected);
    assert.doesNotMatch(result.retrievalWarnings[0], /sensitive-secret-example/);
    assert.equal(result.retrievalRounds[0].status, "failed");
  }
});
