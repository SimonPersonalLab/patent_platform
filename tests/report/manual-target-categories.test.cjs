require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { applyTargetCategoryEdits, targetCategoryEditsSchema } = require("../../src/modules/report/domain/manual-target-categories.ts");

test("人工分类仅修改指定方案和文献，保留原模型证据及其他方案结果", () => {
  const classification = { category: "REVIEW_REQUIRED", candidateCategory: "A", decisionAudit: { verification: "no" }, featureMappings: [{ featureId: "F1" }] };
  const current = { method: "ABC", pendingParts: [], outputs: ["T1", "T2"].map(targetId => ({ targetId, label: targetId, partial: false, results: ["D1", "D2"].map(documentId => ({ documentId, classification })) })) };
  const edits = targetCategoryEditsSchema.parse([{ targetId: "T1", documentId: "D1", category: "A" }]);
  const saved = applyTargetCategoryEdits(current, edits);
  assert.equal(saved.outputs[0].results[0].classification.category, "A");
  assert.equal(saved.outputs[0].results[0].classification.decisionAudit.verification, "no");
  assert.equal(saved.outputs[0].results[1].classification.category, "REVIEW_REQUIRED");
  assert.equal(saved.outputs[1].results[0].classification.category, "REVIEW_REQUIRED");
  assert.equal(current.outputs[0].results[0].classification.category, "REVIEW_REQUIRED");
  assert.deepEqual(applyTargetCategoryEdits(saved, []), saved);
  assert.throws(() => targetCategoryEditsSchema.parse([{ targetId: "T1", documentId: "D1", category: "UNKNOWN" }]));
});
