require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateClassificationDecision } = require("../../src/modules/report/domain/classification-v2.ts");

const input = { targetId: "T1", targetVersion: 1, documentIds: ["D1", "D2"], dateStatusByDocument: { D1: "PASS", D2: "PASS" }, evidence: [
  { id: "E1", documentId: "D1", text: "原文一", locator: "[0010]", verified: true },
  { id: "E2", documentId: "D2", text: "原文二", locator: "[0020]", verified: true },
] };
const common = { targetId: "T1", targetVersion: 1, reason: "分析依据", missingInformation: [] };

test("Y 必须有同一目标下两篇不同文献及各自证据", () => {
  const y = { ...common, result: "Y_COMBINATION_CANDIDATE", combinationId: "Y1", documentIds: ["D1", "D2"], closestDocumentId: "D1", motivation: "相同技术问题", distinguishingFeatureIds: ["F1"], actualTechnicalProblem: "改善冷却", obstacles: [], evidenceIds: ["E1", "E2"] };
  assert.equal(validateClassificationDecision(input, y).valid, true);
  assert.equal(validateClassificationDecision(input, { ...y, documentIds: ["D1", "D1"] }).valid, false);
  assert.equal(validateClassificationDecision(input, { ...y, evidenceIds: ["E1"] }).valid, false);
  assert.equal(validateClassificationDecision(input, { ...y, targetVersion: 2 }).valid, false);
});

test("候选分类仍须有效证据，历史日期状态不再参与判定", () => {
  const x = { ...common, result: "X_NOVELTY_CANDIDATE", documentId: "D1", evidenceIds: ["E1"], sameSolution: true, relationshipsPreserved: true };
  assert.equal(validateClassificationDecision(input, x).valid, true);
  assert.equal(validateClassificationDecision(input, { ...x, sameSolution: false }).valid, false);
  assert.equal(validateClassificationDecision(input, { ...x, evidenceIds: ["E2"] }).valid, false);
  for (const dateStatusByDocument of [undefined, {}, { D1: "UNKNOWN" }, { D1: "SPECIAL_RECHECK" }]) {
    assert.equal(validateClassificationDecision({ ...input, dateStatusByDocument }, x).valid, true);
  }
});

test("关键 X/Y 疑点未解决不能直接判 A", () => {
  const a = { ...common, result: "A_CANDIDATE", documentId: "D1", evidenceIds: ["E1"], xEvaluated: true, yEvaluated: true, evaluatedScope: "已选组合", unresolvedKeyIssues: [] };
  assert.equal(validateClassificationDecision(input, a).valid, true);
  assert.equal(validateClassificationDecision(input, { ...a, yEvaluated: false }).valid, false);
  assert.equal(validateClassificationDecision(input, { ...a, unresolvedKeyIssues: ["组合启示不明"] }).valid, false);
});

test("单篇创造性候选须引用单独核验的公知常识证据", () => {
  const x = { ...common, result: "X_INVENTIVENESS_CANDIDATE", documentId: "D1", evidenceIds: ["E1"], commonKnowledgeEvidenceIds: ["K1"], distinguishingFeatureIds: ["F1"], actualTechnicalProblem: "改善控制" };
  const withKnowledge = { ...input, evidence: [...input.evidence, { id: "K1", documentId: "手册", kind: "COMMON_KNOWLEDGE", text: "公开的技术内容", locator: "第10页", verified: true }] };
  assert.equal(validateClassificationDecision(withKnowledge, x).valid, true);
  assert.equal(validateClassificationDecision(input, x).valid, false);
  assert.equal(validateClassificationDecision(withKnowledge, { ...x, commonKnowledgeEvidenceIds: ["E1"] }).valid, false);
});
