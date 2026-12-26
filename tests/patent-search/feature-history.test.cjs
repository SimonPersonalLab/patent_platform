require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { featureHistoryFields } = require("../../src/modules/patent-search/domain/feature-history.ts");
const { legacyReportTask } = require("../../src/modules/report/server/legacy-workspace.ts");
const { featurePlanFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { validateWorkbenchFormula } = require("../../src/modules/patent-search/domain/formula.ts");

// 仅替换会话存储，走实际 POST 参数校验和旧记录恢复路径。
function loadRoute() {
  const filename = require.resolve("../../app/api/patent/search-formula-history/route.ts");
  const load = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@/modules/conversations/server/anonymous-session") return { getAnonymousResourceId: async () => "owner" };
    if (name === "@/modules/conversations/server/service") return {
      createConversation: async () => ({ id: "history", type: "search_formula" }),
      updateConversation: async (_, id, patch) => ({ id, type: "search_formula", ...patch }),
    };
    return load.call(this, name, ...args);
  };
  try { return require(filename).POST; }
  finally { Module._load = load; delete require.cache[filename]; }
}
const post = loadRoute();
const save = body => post(new Request("http://localhost/api/patent/search-formula-history", {
  method: "POST", body: JSON.stringify(body),
}));
const disclosure = {
  inventionName: "移动机器人", technicalField: "", backgroundTechnology: "", technicalProblem: "",
  technicalSolution: "", beneficialEffects: "", keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 0,
};
const snapshot = {
  fileName: "测试方案", selectedTemplate: "keywords-only", keywords: ["移动机器人"], ipcList: [],
  formula: '("移动机器人")', confirmed: true, results: [], total: 0,
};
function featureSearch(conditions) {
  const features = conditions.map((_, index) => ({
    id: "F" + index, text: "技术特征" + index, importance: "CORE", isInnovation: true, synonyms: [],
  }));
  const routes = conditions.map((condition, index) => ({
    id: "route" + index, featureId: features[index].id, label: features[index].text, purpose: "SEMANTIC",
    keywordMatch: "all", ipcCodes: [], ...condition,
  }));
  return { disclosure, warnings: [], retrievalPlan: { mode: "feature-semantic", features, routes } };
}

test("旧快照和旧客户端只提供首条式时，从计划恢复完整并集、手动排除词与启用的分类号", async () => {
  const source = {
    ...snapshot, ipcList: [{ code: "G06F", name: "未启用" }, { code: "G01S", name: "雷达" }],
    featureSearch: featureSearch([
      { keywords: ["移动机器人"], searchMode: "keywords", ipcCodes: ["G06F"] },
      { keywords: ["激光雷达", "LiDAR"], keywordGroups: [{ operator: "OR", keywords: ["激光雷达", "LiDAR"] }],
        searchMode: "keywords_ipc", ipcCodes: ["G01S"] },
      { keywords: ["惯性导航", "车载"], formulaMode: "manual", formula: '"惯性导航" AND NOT "车载"' },
      { keywords: ["停用关键词"], searchMode: "ipc", ipcCodes: ["G01C"] },
    ]),
  };
  const expected = '(("移动机器人")) OR ((("激光雷达" OR "LiDAR")) AND (G01S)) OR ("惯性导航" AND NOT "车载") OR ((G01C))';
  const response = await save(source);
  assert.equal(response.status, 201);
  const { searchResults } = await response.json();
  assert.equal(searchResults.formula, expected);
  assert.equal(searchResults.selectedTemplate, "ipc-keywords");
  assert.deepEqual(searchResults.keywords, ["移动机器人", "激光雷达", "LiDAR", "惯性导航", "车载"]);
  assert.deepEqual(searchResults.ipcList, [{ code: "G01S", name: "雷达" }, { code: "G01C", name: "" }]);
  for (const data of [source, searchResults]) {
    const { state } = legacyReportTask({ id: "row", type: "search_formula", searchResults: data });
    assert.equal(state.generatedFormula, expected);
    assert.deepEqual(state.strategy.ipcCodes, ["G01S", "G01C"]);
    assert.deepEqual(state.retrievalPlan.routes, source.featureSearch.retrievalPlan.routes);
  }
  assert.equal(source.formula, snapshot.formula);
});

test("统一检索保存 AND 组合和筛选，转入报告仍保留两项特征和原始命中方式", async () => {
  const search = featureSearch([{ keywords: ["移动机器人"] }, { keywords: ["激光雷达"], searchMode: "keywords_ipc", ipcCodes: ["G01S"] }]);
  const feature = { ...search, connector: "AND", resultFilter: { method: "semantic", routeId: "unit:0" } };
  const results = [{ id: "p", title: "定位", applicant: "", publicationNumber: "CN123456789A", publicationDate: "",
    abstract: "", retrievalRouteIds: ["unit:0:keyword", "unit:0:semantic"] }];
  const exploration = { status: "ready", keyword: 1, semantic: 1, both: 1, vectors: [{ id: "p", version: "v1", unit: 0 }] };
  const response = await save({ ...snapshot, results, total: 1, exploration, featureSearch: feature });
  assert.equal(response.status, 201);
  const { searchResults } = await response.json();
  const expected = featurePlanFormula(search.retrievalPlan, "AND");
  assert.equal(searchResults.formula, expected);
  const { state } = legacyReportTask({ id: "row", type: "search_formula", searchResults });
  assert.equal(state.generatedFormula, expected);
  assert.equal(state.manualSearch.formulaLabels.connector, "AND");
  assert.equal(state.manualSearch.formulaLabels.features.length, 2);
  assert.deepEqual(state.searchResult.items[0].retrievalRouteIds, results[0].retrievalRouteIds);
});

test("仅 IPC 可保存和还原，普通单式仍须有关键词，实际检索条件不能留空", async () => {
  const ipc = { ...snapshot, selectedTemplate: "ipc-only", keywords: [], ipcList: [{ code: "G01S", name: "" }], formula: "(G01S)" };
  const plan = featureSearch([{ keywords: [], searchMode: "ipc", ipcCodes: ["G01S"] }]);
  for (const source of [ipc, { ...ipc, featureSearch: plan }, snapshot]) {
    const response = await save(source);
    assert.equal(response.status, 201);
    const row = await response.json();
    assert.equal(row.title, source.keywords[0] || "G01S");
    assert.equal(legacyReportTask(row).state.generatedFormula, source.formula);
  }
  for (const invalid of [
    { ...snapshot, keywords: [] }, { ...snapshot, formula: "" }, { ...snapshot, formula: null },
    { ...snapshot, formula: "词".repeat(2001) }, { ...ipc, ipcList: [] }, { ...ipc, formula: '"错误关键词"' },
    { ...ipc, featureSearch: plan, formula: null },
    { ...snapshot, featureSearch: featureSearch([{ keywords: ["移动机器人"] }, { keywords: [], keywordStatus: "needs_confirmation" }]) },
  ]) assert.equal((await save(invalid)).status, 400);
});

test("超长或过于复杂的合并式只保留逐项计划，历史再次打开不会把第一条当作完整检索式", async () => {
  for (const [count, length, issue] of [[25, 90, /2000/], [50, 2, /过于复杂/]]) {
    const search = featureSearch(Array.from({ length: count }, (_, i) => ({ keywords: ["词".repeat(length) + i] })));
    assert.throws(() => validateWorkbenchFormula(featurePlanFormula(search.retrievalPlan)), issue);
    const summary = featureHistoryFields(search.retrievalPlan);
    assert.equal(summary.formula, null);
    const response = await save({ ...snapshot, ...summary, featureSearch: search });
    assert.equal(response.status, 201);
    const row = await response.json();
    assert.equal(row.searchResults.formula, null);
    for (const formula of [null, '("旧记录只存的第一条")']) {
      const { state } = legacyReportTask({ ...row, searchResults: { ...row.searchResults, formula } });
      assert.equal(state.generatedFormula, undefined);
      assert.deepEqual(state.retrievalPlan.routes, search.retrievalPlan.routes);
    }
  }
});
