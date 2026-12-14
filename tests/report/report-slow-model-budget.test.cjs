require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {featureStageTimeoutMs,reportPreparationTimeoutMs,withPreparationBudget,preparationCall} = require("../../src/modules/patent-search/server/preparation-budget.ts");
function configure(t, values) {
  for (const key of ["REPORT_SECTIONS_TIMEOUT_MS","REPORT_UNITS_TIMEOUT_MS","REPORT_HIERARCHY_TIMEOUT_MS","REPORT_REPAIR_TIMEOUT_MS","REPORT_PREPARATION_TIMEOUT_MS","AI_RUNTIME_PROFILE","AI_TEXT_MODEL_FAMILY","OPENAI_CHAT_MODEL","OPENAI_BASE_URL","OPENAI_STRUCTURED_MODEL","OPENAI_STRUCTURED_BASE_URL"]) {
    const previous = process.env[key];
    if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key];
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
  }
}
test("按实际structured模型识别公司DeepSeek，自动采用慢速准备预算", t => {
  configure(t,{AI_RUNTIME_PROFILE:"standard",AI_TEXT_MODEL_FAMILY:"auto",OPENAI_CHAT_MODEL:"other-model",OPENAI_STRUCTURED_MODEL:"deepseek:671b",OPENAI_STRUCTURED_BASE_URL:"http://mock.invalid/v1"});
  for (const stage of ["sections","units","hierarchy","repair"]) assert.equal(featureStageTimeoutMs(stage),300000);
  assert.equal(reportPreparationTimeoutMs(),1800000);
});
test("显式时限继续优先，其他标准部署保持原时限", t => {
  configure(t,{AI_RUNTIME_PROFILE:"standard",AI_TEXT_MODEL_FAMILY:"generic",OPENAI_STRUCTURED_MODEL:"other-model",REPORT_UNITS_TIMEOUT_MS:"150000"});
  assert.equal(featureStageTimeoutMs("units"),150000);
  assert.equal(featureStageTimeoutMs("hierarchy"),120000);
  assert.equal(reportPreparationTimeoutMs(),360000);
});
test("单次时限增加后仍受总体预算限制，晚到结果不被采用", async t => {
  configure(t,{AI_RUNTIME_PROFILE:"slow",AI_TEXT_MODEL_FAMILY:"generic"});
  assert.equal(featureStageTimeoutMs("units"),300000);
  await assert.rejects(withPreparationBudget(() => preparationCall(() => new Promise(resolve => setTimeout(() => resolve("晚到"),40)),1000),10), error => error.deadlineScope === "overall");
});
