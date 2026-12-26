require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { initialExploration, resultPageSchema } = require("../../src/modules/patent-search/contracts/exploration.ts");
const { patentSearchStrategySchema } = require("../../src/modules/patent-search/contracts/agent.ts");
const { parsePatentFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const { formulaToQuery } = require("../../src/modules/patent-search/domain/query.ts");
const { explorePatents, semanticConstraint, roundMembership } = require("../../src/modules/patent-search/server/search/exploration.ts");
const { reportPatentSearchResultSchema } = require("../../src/modules/report/contracts.ts");
const { prepareSelectedReferences } = require("../../src/modules/report/server/direct-report.ts");

const text = "焊接夹具利用导向轨道对待焊接工件进行定位，并使端面保持平行。";
const query = (extra = {}, options = {}) => ({
  topic: "夹具", formula: "夹具 AND B23K", keywords: [], ipcCodes: [], sortBy: "relevance", explanation: "",
  exploration: { ...initialExploration(text), ...options }, ...extra,
});
function searchStub() {
  const calls = [], inputs = [];
  const config = { textIndex: "text", semanticIndex: "semantic", vectorField: "v", vectorEnabled: true,
    embeddingVersion: "v1", url: "local", readinessTtlMs: 0, timeoutMs: 1000 };
  const request = async (path, body) => {
    calls.push({ path, body });
    if (path === "semantic/_mapping") return { semantic: { mappings: { properties: { v: { type: "knn_vector", dimension: 2 } } } } };
    if (path === "semantic/_search") return { hits: { hits: [{ _score: 0.89, _source: { patent_id: "D1", content_version: "3" } }] } };
    assert.equal(path, "text/_search");
    return { hits: { total: { value: 121 }, hits: Array.from({ length: 11 }, (_, i) => ({
      _source: { patent_id: "D" + (i + 1), doc_number: String(123456701 + i), kind: "U", title: "夹具" },
      matched_queries: i ? ["lexical"] : ["lexical", "semantic", "formula-group:0"],
      sort: [1, "D" + (i + 1)], highlight: { title: ["夹具"] },
    })) }, aggregations: { sources: { buckets: { keyword: { doc_count: 121 }, semantic: { doc_count: 1 }, both: { doc_count: 1 } } } } };
  };
  return { calls, inputs, config, request, embed: async value => { inputs.push(value); return [0.1, 0.2]; } };
}

test("三种模式分别校验必填项，语义模式忽略前端隐藏的式子，后端拒绝冲突及无界检索", () => {
  const valid = (...args) => patentSearchStrategySchema.safeParse(query(...args)).success;
  assert.ok(valid());
  assert.ok(valid({ formula: undefined }, { mode: "semantic" }));
  assert.ok(valid({}, { mode: "formula", semanticText: "" }));
  assert.ok(valid({ formula: undefined }, { ipc: "H01M、B23K 37/04" }));
  assert.ok(!valid({}, { mode: "semantic" }));
  assert.ok(!valid({}, { semanticText: " " }));
  assert.ok(!valid({ formula: undefined }, { ipc: "B23K", ipcPolicy: "prefer" }));
  assert.ok(!valid({}, { ipc: "B23$" }));
  assert.ok(!valid({}, { topK: 80 }));
  assert.ok(!valid({ docNumber: "CN212485369U" }));
  assert.ok(!resultPageSchema.safeParse({ cursor: ["x", 1] }).success);
  assert.ok(!resultPageSchema.safeParse({ vectors: ["forged"] }).success);
});

test("语义只放宽普通正向词，字段限制、括号和 NOT 仍按原树过滤，宽松 IPC 不删除排除分类", () => {
  const tree = parsePatentFormula('(夹具 AND B23K AND NOT (回收 OR B65H)) OR (TI="定位" AND CL="导轨")', "FULL");
  const strict = semanticConstraint(tree, true).bool.should;
  assert.deepEqual(strict[1], semanticConstraint(tree.right, false));
  assert.deepEqual(strict[0].bool.filter[1], formulaToQuery(tree.left.right));
  assert.deepEqual(strict[0].bool.filter[0].bool.filter, [{ match_all: {} }, { prefix: { ipc_codes: "B23K" } }]);
  const relaxed = JSON.stringify(semanticConstraint(tree, false));
  assert.doesNotMatch(relaxed, /夹具|B23K/);
  for (const value of ["回收", "B65H", "must_not", "定位", "claims_text", "导轨"]) assert.ok(relaxed.includes(value));
});

test("混合检索沿用独立方案，按 IPC、日期、申请人筛选，快照翻页与来源筛选无需再次向量化", async () => {
  const deps = searchStub();
  const strategy = query({ formula: "(夹具 AND B23K) OR (定位 AND B23K)", applicant: "测试公司",
    appDateFrom: "2020-01-01", dateTo: "2025-01-01" }, { ipc: "B23", topK: 200 });
  const result = await explorePatents(strategy, {}, undefined, deps);
  const first = reportPatentSearchResultSchema.parse(result.searchResult);
  const vec = deps.calls.find(call => call.body?.query?.knn).body.query.knn.v;
  assert.deepEqual(deps.inputs, [text]);
  assert.equal(vec.k, 64, "旧 topK 不固定新检索的结果数");
  assert.match(JSON.stringify(vec.filter), /B23/);
  assert.match(JSON.stringify(vec.filter), /测试公司/);
  assert.doesNotMatch(JSON.stringify(vec.filter), /app_date/);
  assert.match(JSON.stringify(deps.calls.at(-1).body.query), /app_date/);
  assert.equal(first.total, 121);
  assert.equal(first.items.length, 10);
  assert.deepEqual(first.items[0].retrievalRouteIds, ["formula-group:0", "manual:semantic"]);
  assert.equal(first.items[0].semanticRank, 1);
  assert.equal(first.exploration.both, 1);
  assert.deepEqual(first.exploration.next, [1, "D10"]);
  const before = deps.calls.length;
  await explorePatents(strategy, { cursor: first.exploration.next, channel: "extra", filter: "测试", routes: ["manual:semantic"] }, first.exploration, deps);
  assert.equal(deps.calls.length, before + 1);
  assert.deepEqual(deps.inputs, [text]);
  assert.deepEqual(deps.calls.at(-1).body.search_after, [1, "D10"]);
  assert.match(JSON.stringify(deps.calls.at(-1).body.query), /must_not/);
  assert.match(JSON.stringify(deps.calls.at(-1).body.query), /测试/);
});

test("手写 IPC 始终严格限定，附加 IPC 可优先匹配或停用，纯检索式不触发模型", async () => {
  for (const ipcPolicy of ["strict", "prefer", "off"]) {
    const deps = searchStub();
    await explorePatents(query({ formula: "B23K OR B23Q" }, { ipcPolicy, ipc: "G01B" }), {}, undefined, deps);
    const vec = deps.calls.find(call => call.body?.query?.knn).body.query.knn.v;
    assert.match(JSON.stringify(vec.filter), /B23K.*B23Q/);
    assert.equal(JSON.stringify(vec.filter).includes("G01B"), ipcPolicy === "strict");
    assert.equal(JSON.stringify(deps.calls.at(-1).body.query).includes("G01B"), ipcPolicy !== "off");
    assert.equal(JSON.stringify(deps.calls.at(-1).body.query).includes("constant_score"), ipcPolicy === "prefer");
  }
  const deps = searchStub();
  await explorePatents(query({}, { mode: "formula" }), {}, undefined, deps);
  assert.deepEqual(deps.inputs, []);
  assert.equal(deps.calls.length, 1);
});

test("语义不可用时混合检索明确提示降级，纯语义不返回伪造结果", async () => {
  const deps = searchStub();
  deps.config.vectorEnabled = false;
  const result = await explorePatents(query(), {}, undefined, deps);
  assert.match(result.warnings.join(), /语义检索暂不可用/);
  assert.equal(result.searchResult.exploration.status, "disabled");
  await assert.rejects(() => explorePatents(query({ formula: undefined }, { mode: "semantic" }), {}, undefined, deps), /语义检索暂不可用/);
});

test("比较两轮使用前一轮的完整表达式、筛选和已核验的语义候选", async () => {
  const deps = searchStub();
  const previous = query({ formula: "定位 AND B23K", applicant: "测试企业" });
  const membership = roundMembership(previous, { vectors: [{ id: "oldPatent", version: "5" }] });
  await explorePatents(query({ formula: "工件" }, { mode: "formula" }), {}, undefined, { ...deps, excludeRound: membership });
  const filter = JSON.stringify(deps.calls.at(-1).body.query.bool.filter);
  for (const token of ["must_not", "定位", "测试企业", "B23K", "oldPatent", "content_version"]) assert.ok(filter.includes(token));
  assert.deepEqual(deps.inputs, []);
});

test("报告预览和导出沿用本轮检索式和范围，未选择特征的 IPC 不进入报告", () => {
  const { buildReportData, buildReportPreviewData } = require("../../src/modules/report/domain/report-data.ts");
  const state = { manualSearch: query({ formula: "B23K" }, { ipc: "B23", topK: 50 }),
    disclosure: { inventionName: "夹具" }, generatedFormula: "B23K", searchResult: { exploration: { status: "ready" } },
    retrievalPlan: { mode: "feature-semantic", features: [], routes: [{ searchMode: "ipc", ipcCodes: ["H01M"] }] } };
  const data = buildReportData(state);
  assert.deepEqual(data.ipcList, [{ code: "B23K" }, { code: "B23" }]);
  assert.equal(data.generatedFormula, buildReportPreviewData(state).generatedFormula);
  assert.match(data.generatedFormula, /混合检索.*50 篇.*严格限定/);
  assert.doesNotMatch(data.generatedFormula, /H01M/);
});

function previewSearch(manualSearch, snapshot, state = {}) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { buildReportPreviewData } = require("../../src/modules/report/domain/report-data.ts");
  const { ReportPreview } = require("../../src/modules/report/components/report-preview.tsx");
  const data = buildReportPreviewData({ disclosure: { inventionName: "夹具", technicalSolution: "未参与查询的原文" },
    manualSearch, searchResult: { exploration: snapshot }, ...state });
  const view = renderToStaticMarkup(createElement(ReportPreview, { data }));
  return { ...data, view: view.match(/aria-label="检索信息">([\s\S]*?)<\/section>/)[1] };
}

test("检索信息区区分单路、混合与直接比对，保留真实零命中，忽略旧式和未启用的语义输入", () => {
  const snapshot = { status: "ready", keyword: 21, semantic: 0, both: 0 };
  const hybrid = previewSearch(query(), snapshot);
  for (const content of [hybrid.generatedFormula, hybrid.view]) {
    assert.match(content, /检索式检索[\s\S]*命中 21 篇[\s\S]*夹具 AND B23K/);
    assert.match(content, /语义检索[\s\S]*命中 0 篇/);
    assert.ok(content.includes(text));
    assert.doesNotMatch(content, /未参与查询的原文/);
  }
  const semantic = previewSearch(query({ formula: undefined }, { mode: "semantic" }), snapshot, { generatedFormula: "旧式" });
  assert.ok(semantic.view.includes(text));
  assert.doesNotMatch(semantic.view + semantic.generatedFormula, /旧式|检索式检索|共同命中/);
  const formula = previewSearch(query({}, { mode: "formula" }), snapshot);
  assert.match(formula.view, /检索式检索/);
  assert.doesNotMatch(formula.view + formula.generatedFormula, /语义检索|导向轨道|共同命中/);
  const direct = previewSearch(query(), snapshot, { directReport: true });
  assert.match(direct.view, /未执行检索/);
  assert.doesNotMatch(direct.view + direct.generatedFormula, /检索式检索|语义检索|夹具 AND|命中/);
});

test("手写描述替代已删除的特征，语义失败与部分检索不会被当成完整结果", () => {
  const formula = "夹具 AND B23K";
  const formulaLabels = { formula, connector: "OR", features: [{ formula, label: "L1-01", title: "原特征", vectorText: null }] };
  const manual = query({ formulaLabels }, { solutionText: "仅供比对的原文" });
  const fallback = previewSearch(manual, { status: "disabled", keyword: 5, semantic: 0, both: 0 });
  assert.ok(fallback.view.includes(text));
  assert.match(fallback.view, /语义检索不可用/);
  assert.doesNotMatch(fallback.view + fallback.generatedFormula, /L1-01|原特征|仅供比对|命中 0 篇|共同命中/);
  const partial = previewSearch(manual, { status: "ready", keyword: 5, semantic: 4, both: 2, partial: true });
  assert.match(partial.view, /仅完成部分匹配/);
  assert.match(partial.view, /共同命中 2 篇，去重后共 7 篇/);
});

test("长语义输入只保留送入检索的部分，旧报告只恢复实际执行的逐特征检索", async () => {
  const manual = query({}, { semanticText: "测试".repeat(2000) + "未参与的尾段" });
  const deps = searchStub();
  const { searchResult } = await explorePatents(manual, {}, undefined, deps);
  const data = previewSearch(manual, searchResult.exploration);
  assert.equal(data.searchInfo.semanticInputs[0].text, deps.inputs[0]);
  assert.doesNotMatch(data.view + data.generatedFormula, /未参与的尾段/);
  assert.match(data.view, /4,000/);
  const legacy = previewSearch(undefined, undefined, {
    generatedFormula: "夹具 AND B23K",
    retrievalPlan: { features: [{ id: "F1" }], targetStructure: { features: [{ id: "F1", hierarchyLevel: "L1" }] },
      routes: [{ id: "A", featureId: "F1", semanticQuery: text }, { id: "B", semanticQuery: "未执行路线" }] },
    retrievalRounds: [{ routeId: "A:semantic", status: "completed" }, { routeId: "B:semantic", status: "failed" }],
  });
  assert.match(legacy.view, /L1-01.*导向轨道/);
  assert.doesNotMatch(legacy.view, /未执行路线|命中 \d+ 篇/);
});

test("跨页文献通过公开号核验进入比对，客户端不可自填专利正文", async () => {
  const state = { manualSearch: query(), searchResult: { items: [] } };
  const selected = await prepareSelectedReferences({
    selectedPatentIds: [], publicationNumbers: ["CN212485369U"], technicalSolution: text, uploadedReferences: [],
    additionalPatents: [{ title: "伪造记录" }],
  }, state, async (params, options) => {
    assert.equal(params.docNumber, "CN212485369U");
    assert.equal(options.backend, "postgres");
    return { items: [{ id: "real", title: "夹具", docNumber: "212485369", kind: "U" }] };
  });
  assert.deepEqual(selected.selectedPatentIds, ["real"]);
  assert.equal(selected.additionalPatents[0].title, "夹具");
});
