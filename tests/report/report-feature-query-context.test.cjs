require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { featureQueryContext } = require("../../src/modules/report/server/feature-query-context.ts");
const disclosure = { inventionName: "电池包", technicalField: "电池", technicalSolution: "电池包设置液冷板。", protectionPoints: "", backgroundTechnology: "", beneficialEffects: "", technicalProblem: "", keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 100 };
const task = { id: "00000000-0000-4000-8000-000000000001", status: "awaiting_approval", state: null, pendingApproval: { kind: "strategy", data: { disclosure } } };
test("旧报告状态缺失时仅使用已保存审批快照恢复交底书", () => {
  const context = featureQueryContext(task);
  assert.equal(context.disclosure.technicalSolution, disclosure.technicalSolution);
  assert.equal(context.reportId, task.id);
  assert.equal(featureQueryContext({ ...task, status: "active" }), undefined);
  assert.equal(featureQueryContext({ ...task, pendingApproval: { kind: "document-selection", data: { disclosure } } }), undefined);
  assert.equal(featureQueryContext({ ...task, pendingApproval: { kind: "strategy", data: {} } }), undefined);
});
