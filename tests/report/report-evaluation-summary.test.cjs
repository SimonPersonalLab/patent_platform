require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { formatEvaluationSummary } = require("../../src/modules/report/domain/evaluation-summary.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");

const base = { proposalGrade: "C", authorizationProspect: "低", usageProspect: "高", standardAdaptation: false, vehicleApplication: true, enforceability: "高", searchResults: [] };
test("三行格式符合模板，包含级别单位及 X/Y 文件数量", () => {
  const result = formatEvaluationSummary({ ...base, searchResults: [
    { id: "D1", publicationNumber: "CN123456789A", category: "X" },
    { id: "D2", publicationNumber: "CN123456789A", category: "X" },
    { id: "D3", publicationNumber: "CN223456789A", category: "Y" },
    { id: "D4", category: "REVIEW_REQUIRED" }, { id: "D5", category: "A" },
  ] });
  assert.equal(result.gradeLine, "提案等级：C 级");
  assert.equal(result.authorizationLine, "授权前景-低：X-1 件，Y-1 件");
  assert.equal(result.usageLine, "用途前景-高：标准适配-×，取证难易-易，车型应用：√");
});
for (const [enforceability, expected] of [["高", "易"], ["低", "难"], ["无", "无法取证"], [undefined, "/"]]) {
  test(`维权性${enforceability || "未知"}对应取证难易${expected}`, () => {
    assert.ok(formatEvaluationSummary({ ...base, enforceability }).usageLine.includes(`取证难易-${expected}`));
  });
}
test("自动评估沿用确认的标准适配及产品应用，历史字段保持兼容", () => {
  const data = buildReportData({ disclosure: { inventionName: "提案" }, evaluationConfirmation: { proposalName: "提案", isStandardEssentialPatent: true, isUsedOnProduct: false, enforceability: "低" }, evaluation: { authorizationProspect: "高", usageProspect: "高", proposalGrade: "A" }, classifications: [] });
  assert.equal(data.standardAdaptation, true);
  assert.equal(data.vehicleApplication, false);
  assert.match(formatEvaluationSummary(data).usageLine, /标准适配-√，取证难易-难，车型应用：×/);
  assert.equal(formatEvaluationSummary({ ...base, proposalGrade: "不通过" }).gradeLine, "提案等级：不通过");
});
