require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { preclassifyRetrievalCandidates, rankReportCandidatesByRetrieval } = require("../../src/modules/report/domain/retrieval-preclassification.ts");
const { retrieveReportFeatures, rankReportFeatureCandidates } = require("../../src/modules/report/server/feature-search.ts");
const { buildReportKeywordFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { parsePatentFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const state = (n = 3) => {
  const features = Array.from({ length: n }, (_, i) => ({ id: `F${i + 1}`, text: `技术特征${i + 1}`, importance: "KEY", isInnovation: false, synonyms: [] }));
  const routes = features.map(f => ({ id: `feature-${f.id}`, featureId: f.id, keywords: [f.text], ipcCodes: [], semanticQuery: f.text }));
  return { reportId: "test", status: "active", disclosure: {}, retrievalPlan: { mode: "feature-semantic", features, routes }, retrievalRounds: routes.map(r => ({ routeId: `${r.id}:keyword`, status: "completed" })) };
};
const patent = (id, features, score = 0) => ({ id, docNumber: `CN${id}A`, title: id, abstract: "", kind: "A", pubDate: "", applicant: "", ipcCodes: [], relevanceScore: score, retrievalRouteIds: features.map(f => `feature-${f}:keyword`) });

test("按不同特征命中数降序，同一特征重复或跨通道召回不增加计数，旧OR召回不混入", () => {
  const one = patent("one", ["F1"], 999); one.retrievalRouteIds.push("feature-F1:keyword", "feature-F1:semantic", "feature-F3:fulltext");
  const result = preclassifyRetrievalCandidates(state(), [one, patent("two", ["F1", "F2"], 0)]);
  assert.deepEqual(result.items.map(p => p.id), ["two", "one"]);
  assert.equal(result.items[1].retrievalMatchedFeatureCount, 1);
  assert.deepEqual(result.preliminary.documents.find(d => d.id === "one").semanticFeatureIds, ["F1"]);
});
test("单篇命中所有特征初判X，初判独立于最终类别且不触发模型调用", async () => {
  const input = { ...state(), searchResult: { total: 2, offset: 0, limit: 50, items: [patent("full", ["F1", "F2", "F3"]), patent("other", ["F1"])] } };
  let calls = 0;
  const result = await rankReportFeatureCandidates(input, () => { calls++; throw new Error("不应调用标题摘要排序模型"); });
  assert.equal(calls, 0);
  assert.equal(result.searchResult.items[0].preliminaryCategory, "X");
  assert.equal(result.searchResult.items[1].preliminaryCategory, "A");
  assert.equal(result.classifications, undefined);
  assert.deepEqual(result.candidateScreening[0].matchedFeatureIds, [], "检索命中不冒充全文已公开特征");
});
test("没有全覆盖单篇时，以命中最多的文献与补足文献形成Y初判", () => {
  const result = preclassifyRetrievalCandidates(state(), [patent("anchor", ["F1", "F2"], 1), patent("fill", ["F3"], 0), patent("background", ["F1"], 9)]);
  assert.equal(result.preliminary.closestDocumentId, "anchor");
  assert.deepEqual(result.preliminary.combinations[0].documentIds, ["anchor", "fill"]);
  assert.equal(result.items.find(p => p.id === "fill").preliminaryCategory, "Y");
  assert.equal(result.items.find(p => p.id === "background").preliminaryCategory, "A");
});
test("三篇互补组合能覆盖全部特征，每篇均保有独立贡献", () => {
  const result = preclassifyRetrievalCandidates(state(), [patent("a", ["F1"]), patent("b", ["F2"]), patent("c", ["F3"])]);
  assert.equal(result.preliminary.combinations[0].documentIds.length, 3);
  assert.ok(result.items.every(p => p.preliminaryCategory === "Y"));
});
test("保留十篇之后的候选与唯一补足文献，按命中特征数展示供选择", () => {
  const input = state();
  input.searchResult = { total: 16, offset: 0, limit: 50, items: [...Array.from({ length: 15 }, (_, i) => patent(`anchor-${i}`, ["F1", "F2"], 100 - i)), patent("unique-fill", ["F3"])] };
  const result = rankReportCandidatesByRetrieval(input);
  assert.equal(result.searchResult.items.length, 16);
  assert.ok(result.searchResult.items.some(p => p.id === "unique-fill"));
  assert.equal(result.searchResult.items[0].id, "anchor-0");
});
test("无法覆盖全部特征时初判A仅限本轮范围；首轮失败时不把缺失当作无关联", () => {
  const input = state();
  const available = [patent("a", ["F1"]), patent("b", ["F2"])];
  assert.deepEqual(preclassifyRetrievalCandidates(input, available).preliminary.missingFeatureIds, ["F3"]);
  assert.ok(preclassifyRetrievalCandidates(input, available).items.every(p => p.preliminaryCategory === "A"));
  input.retrievalRounds[2].status = "failed";
  assert.ok(preclassifyRetrievalCandidates(input, available).items.every(p => p.preliminaryCategory === "UNDETERMINED"));
});
test("二级特征不进入程序计数，复杂组合保留初判并标记需复核", () => {
  const input = state(4);
  input.retrievalPlan.queryScope = "L1";
  input.retrievalPlan.targetStructure = { features: input.retrievalPlan.features.map(f => ({ id: f.id, hierarchyLevel: "L1" })).concat({ id: "F5", hierarchyLevel: "L2", parentFeatureId: "F1" }) };
  input.retrievalPlan.features.push({ id: "F5", text: "二级" });
  const result = preclassifyRetrievalCandidates(input, [1, 2, 3, 4].map(i => patent(String(i), [`F${i}`])));
  assert.equal(result.preliminary.featureIds.length, 4);
  assert.equal(result.preliminary.combinations[0].documentIds.length, 4);
  assert.equal(result.preliminary.combinations[0].requiresReview, true);
});
test("同一检索结果内重复专利不影响计数或RRF，按公开号跨特征保留来源", async () => {
  const result = await retrieveReportFeatures(state(2), { mode: "keyword", keyword: async r => ({ status: "ready", items: [patent("same", []), patent("same", [])] }) });
  assert.equal(result.retrievalCandidateCount, 1);
  assert.equal(result.searchResult.items[0].retrievalMatchedFeatureCount, 2);
  assert.equal(result.searchResult.items[0].retrievalRouteIds.length, 2);
  assert.equal(result.searchResult.items[0].preliminaryCategory, "X");
});
test("简式去掉字段限定，八个关键词及分类号仍符合语法上限", () => {
  const formula = buildReportKeywordFormula(Array.from({ length: 8 }, (_, i) => `技术词${i}`), ["H01M", "B60R"]);
  assert.doesNotThrow(() => parsePatentFormula(formula));
  for (const field of ["TIAB=", "CL=", "DESC=", "IPC="]) assert.ok(!formula.includes(field));
  assert.ok(formula.endsWith('AND (H01M OR B60R)'));
  assert.match(formula, / AND /);
});
