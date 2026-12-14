require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { renderToStaticMarkup } = require("react-dom/server");
const { ReportFeatureMatchSummary } = require("../../src/modules/report/components/report-feature-match-summary.tsx");

test("界面区分明确匹配数量、信息不足、未完成及历史无计数记录", () => {
  const render = patent => renderToStaticMarkup(ReportFeatureMatchSummary({ patent }));
  assert.match(render({ matchedFeatureCount: 3, evaluatedFeatureCount: 10, featureMatchStatus: "completed" }), /匹配 3\/10 项一级特征/);
  assert.match(render({ matchedFeatureCount: 0, evaluatedFeatureCount: 10, featureMatchStatus: "insufficient" }), /部分信息不足/);
  assert.match(render({ matchedFeatureCount: 0, partialFeatureCount: 2, evaluatedFeatureCount: 10, featureMatchStatus: "completed" }), /另有 2 项部分匹配/);
  const pending = render({ evaluatedFeatureCount: 10, featureMatchStatus: "pending" });
  assert.match(pending, /待核对/);
  assert.doesNotMatch(pending, /0\/10/);
  assert.equal(render({ relevanceScore: 90 }), "");
  const program = render({ retrievalMatchedFeatureCount: 3, retrievalFeatureTotal: 8, preliminaryCategory: "Y", matchedFeatureCount: 0, featureMatchStatus: "completed" });
  assert.match(program, /检索命中 3\/8/); assert.match(program, /程序初判 Y/); assert.doesNotMatch(program, /完整匹配/);
});

test("报告结构校验保留计数与逐特征依据，兼容旧记录", () => {
  const { reportPatentSchema } = require("../../src/modules/report/contracts.ts");
  const { candidateScreeningSchema } = require("../../src/modules/patent-search/contracts/retrieval.ts");
  const patent = { id: "P1", docNumber: "CN1A", kind: "A", title: "电池温控", abstract: "液冷板", pubDate: "", applicant: "", ipcCodes: [] };
  assert.equal(reportPatentSchema.parse({ ...patent, matchedFeatureCount: 1, evaluatedFeatureCount: 3, featureMatchStatus: "completed" }).matchedFeatureCount, 1);
  assert.equal(reportPatentSchema.parse(patent).featureMatchStatus, undefined);
  const evidence = { featureId: "F1", field: "abstract", quote: "液冷板", reason: "对应液冷结构" };
  const saved = candidateScreeningSchema.parse({ id: "P1", proceed: true, reason: "存在技术交集", matchedFeatureIds: ["F1"], featureMatches: [evidence] });
  assert.deepEqual(saved.featureMatches, [evidence]);
});
