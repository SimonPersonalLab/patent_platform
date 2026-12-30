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

const { applyClassificationReview, parseClassificationReview } = require("../../src/modules/report/server/classification-review.ts");
const { reportWorkflowContextSchema } = require("../../src/modules/report/contracts.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const { buildReportConclusionInput } = require("../../src/modules/report/domain/conclusion.ts");
const { buildAuthorizationBasis } = require("../../src/modules/report/domain/authorization-basis.ts");
const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
const AdmZip = require("adm-zip");

const features = ["电池温差检测", "冷却泵转速调节"];
function fixture(scoped = true) {
  return reportWorkflowContextSchema.parse({
    reportId: "764ab901-cff4-4e24-8d9e-c525441c9ecd", directReport: true, selectedPatentIds: ["D1", "D2"],
    disclosure: { inventionName: "冷却控制", technicalField: "", backgroundTechnology: "", technicalProblem: "",
      technicalSolution: features.join("。"), beneficialEffects: "", keyTechnicalFeatures: features,
      searchKeywords: [], ipcSuggestions: [], sourceTextLength: 20 },
    classifications: ["D1","D2"].map((id, i) => ({
      patent: { id, docNumber: "CN21248536" + i + "U", kind: "U", title: "冷却控制装置" + i, abstract: "", pubDate: "", applicant: "", ipcCodes: [] },
      classification: { category: "REVIEW_REQUIRED", requiresHumanReview: true, confidence: "低", reviewNote: "需核验原文",
        riskFlags: scoped ? ["SCHEME_SCOPE_UNRESOLVED"] : ["CLASSIFICATION_INCOMPLETE"],
        candidateCategory: "EXCLUDE", conclusion: "原始待核对理由", featureMappings: features.map((text, index) =>
          ({ targetFeature: text, referenceDisclosure: "证据" + index, assessment: index ? "未披露" : "已披露" })) },
    })),
    agentTargetClassifications: scoped ? { method: "ABC", evidenceOnly: true, outputs: [],
      pendingParts: [{ id: "P1", featureIds: ["F1"], reason: "归属一" }, { id: "P2", featureIds: ["F2"], reason: "归属二" }] } : undefined,
  });
}
const scopes = features.map((text, i) => ({
  targetId: "manual:" + (i + 1), label: "方案" + (i + 1), features: [text], description: "", partIds: ["P" + (i + 1)],
}));
function edit(index, category, documentId = "D1") {
  return { targetId: scopes[index].targetId, documentId, category };
}

test("普通待复核文献只采纳人工类别，保留原专利和比对证据，重复提交不制造修改记录", () => {
  const state = fixture(false);
  const request = category => ({ classifications: [{ patent: { id: "D1", title: "伪造的标题" },
    classification: { category, conclusion: "虚构依据", manualReview: { changes: ["伪造记录"] } } }] });
  const first = applyClassificationReview(state, request("Y"));
  const reviewed = reportWorkflowContextSchema.parse(applyClassificationReview(first, request("Y")));
  const [row] = reviewed.classifications;
  assert.deepEqual(row.patent, state.classifications[0].patent);
  assert.equal(row.classification.requiresHumanReview, false);
  assert.equal(row.classification.conclusion, "原始待核对理由");
  assert.equal(row.classification.manualReview.changes.length, 1);
  assert.equal(row.classification.manualReview.originalCategory, "REVIEW_REQUIRED");
  assert.equal(reviewed.classifications.length, 2);
  assert.deepEqual(buildReportData(reviewed).searchResults.map(row => row.category), ["Y"]);
  const changed = applyClassificationReview(reviewed, request("X"));
  assert.equal(buildAuthorizationBasis(changed)[0].hasXDocument, true);
  assert.deepEqual(changed.classifications[0].classification.manualReview.changes.map(({ from, to }) => [from, to]),
    [["REVIEW_REQUIRED","Y"], ["Y","X"]]);
  const pending = applyClassificationReview(changed, request("REVIEW_REQUIRED"));
  assert.equal(buildReportData(pending).searchResults[0].category, "REVIEW_REQUIRED");
  assert.equal(buildReportData(applyClassificationReview(pending, request("EXCLUDE"))).searchResults.length, 0);
});

test("逐项确认只处理选中的待核对项，保留已有独立方案及尚未确认的范围", () => {
  const state = fixture();
  const known = { targetId: "C1", label: "独立权利要求1", partial: false,
    results: [{ documentId: "D1", classification: { ...state.classifications[0].classification, category: "Y" } }] };
  state.agentTargetClassifications.outputs.push(known);
  const first = applyClassificationReview(state, { manualScopes: [scopes[0]], targetCategoryEdits: [edit(0,"X")] });
  assert.equal(first.agentTargetClassifications.evidenceOnly, true);
  assert.deepEqual(first.agentTargetClassifications.pendingParts.map(part => part.id), ["P2"]);
  assert.deepEqual(first.agentTargetClassifications.outputs[0], known);
  assert.ok(buildAuthorizationBasis(first).some(item => item.name === "尚未完成评价的方案"));
  const second = applyClassificationReview(first, { manualScopes: [scopes[1]], targetCategoryEdits: [edit(1,"A")] });
  assert.equal(second.agentTargetClassifications.evidenceOnly, undefined);
  assert.deepEqual(second.agentTargetClassifications.outputs.map(output => output.results[0].classification.category), ["Y", "X", "A"]);
  assert.deepEqual(state.agentTargetClassifications.outputs, [known]);
});

test("同一文献分方案确认后，历史快照、授权依据、结论、预览和真实 Word 文件采用同一分类", async () => {
  const state = fixture();
  const reviewed = applyClassificationReview(state, {
    manualScopes: scopes, targetCategoryEdits: [edit(0, "X"), edit(1, "A"), edit(0, "EXCLUDE", "D2"), edit(1, "EXCLUDE", "D2")],
  });
  const restored = reportWorkflowContextSchema.parse(JSON.parse(JSON.stringify(reviewed)));
  assert.ok(restored.agentTargetClassifications.outputs.every(output => output.manualScope.confirmedAt));
  assert.deepEqual(restored.classifications, state.classifications);
  assert.deepEqual(buildAuthorizationBasis(restored).map(p => [p.name, p.hasXDocument, p.relatedADocumentCount, p.requiresHumanReview]),
    [["方案1", true, 0, false], ["方案2", false, 1, false]]);
  const params = buildReportConclusionInput(restored);
  assert.doesNotMatch(params.keyPatentAnalysis, /原始待核对理由|冷却控制装置1/);
  assert.deepEqual(params.keyPatentAnalysis.split("\n").map(JSON.parse).map(row =>
    [row.scope, row.category, row.featureEvidence.map(item => item.targetFeature)]),
    [["方案1","X",[features[0]]], ["方案2","A",[features[1]]]]);
  const data = buildReportData(restored);
  assert.deepEqual(data.searchResults.map(row => [row.id, row.category, row.scopeLabel]), [["D1","X","方案1"],["D1","A","方案2"]]);
  const xml = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  const rows = xml.match(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g).filter(row => row.includes("冷却控制装置0"));
  assert.equal(rows.length, 2);
  assert.match(rows[0], />X<.*方案1.*电池温差检测/s);
  assert.match(rows[1], />A<.*方案2.*冷却泵转速调节/s);
  assert.doesNotMatch(xml, /冷却控制装置1|原始待核对理由/);
});

test("拒绝重复、伪造和跨方案编辑，不能用无归属的汇总数据覆盖指定方案", () => {
  const state = fixture();
  const row = state.classifications[0];
  for (const data of [
    { classifications: [row, row] }, { targetCategoryEdits: [edit(0, "Y")] },
    { manualScopes: [scopes[0], scopes[0]] },
    { manualScopes: [{ ...scopes[0], features: [], description: " " }] },
    { manualScopes: [{ ...scopes[0], features: ["未知特征"] }] },
    { manualScopes: [{ ...scopes[0], partIds: ["P3"] }] },
    { manualScopes: scopes, targetCategoryEdits: [edit(0, "X", "other")] },
    { manualScopes: scopes, targetCategoryEdits: [edit(1, "X"), edit(1, "Y")] },
  ]) assert.throws(() => parseClassificationReview(state, data));
  assert.throws(() => parseClassificationReview(fixture(false), { manualScopes: scopes }));
  assert.equal(applyClassificationReview(state, { classifications: [{ patent: row.patent, classification: { category: "X" } }] })
    .classifications[0].classification.category, "REVIEW_REQUIRED");
});

test("历史记录可通过手填方案确认，不能把其他未选择的特征当作该方案证据", () => {
  const state = fixture();
  delete state.agentTargetClassifications;
  const manualScopes = [{ ...scopes[0], partIds: [], features: [], description: "仅核对第二项权利要求的附加限定" }];
  const reviewed = reportWorkflowContextSchema.parse(applyClassificationReview(state, { manualScopes,
    targetCategoryEdits: [edit(0, "X"), edit(0, "EXCLUDE", "D2")] }));
  assert.equal(reviewed.agentTargetClassifications.outputs[0].results[0].classification.featureMappings.length, 0);
  assert.equal(reviewed.classifications[0].classification.featureMappings.length, 2);
  assert.match(buildReportData(reviewed).searchResults[0].reviewScope, /第二项权利要求/);
  assert.doesNotMatch(buildReportConclusionInput(reviewed).keyPatentAnalysis, /证据0|证据1/);
});

test("重试分析不能覆盖同一文献的人工类型或重新纳入手动排除的文献", () => {
  const { mergeReferenceClassifications } = require("../../src/modules/report/server/reference-selection.ts");
  const state = fixture(false);
  const manual = applyClassificationReview(state, { classifications: state.classifications.map(({ patent }, index) =>
    ({ patent, classification: { category: index ? "EXCLUDE" : "A" } })) });
  const fresh = state.classifications.map(row => ({ ...row, classification: { ...row.classification, category: "X" } }));
  const merged = mergeReferenceClassifications(manual.classifications, fresh, ["D1","D2"]);
  assert.deepEqual(merged.map(row => row.classification.category), ["A", "EXCLUDE"]);
  assert.deepEqual(buildReportData({ ...state, classifications: merged }).searchResults.map(row => row.id), ["D1"]);
});

test("复核接口在认领任务前拒绝未确认方案和跨文献修改，合法请求只转发类型及方案", async () => {
  const fs = require("node:fs"), vm = require("node:vm"), ts = require("typescript");
  let claims = 0, submitted;
  const task = { id: "test", state: fixture(), status: "awaiting_approval", pendingApproval: { kind: "classification-review" } };
  const replacements = {
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/report/server/task-service": { getReportTask: async () => task, claimReportApproval: async () => { claims++; return task; } },
    "@/modules/report/server/direct-report": { ReportMaterialError: class extends Error {} },
    "@/modules/report/server/runtime": { resumeReportWorkflow: async ({ resumeData }) => {
      submitted = resumeData.data;
      return { state: applyClassificationReview(task.state, submitted) };
    } },
  };
  const context = { exports: {}, Response, console, require: name => replacements[name] || require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/api/agent/reports/[id]/resume/route.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const post = data => context.exports.POST({ json: async () => ({ kind: "classification-review", decision: "approve", data }) },
    { params: Promise.resolve({ id: task.id }) });
  for (const data of [{ classifications: [{ patent: { id: "D1" }, classification: { category: "X" } }] },
    { manualScopes: scopes, targetCategoryEdits: [edit(0, "X", "absent")] },
    { targetCategoryEdits: [edit(0, "Y")] }]) {
    assert.equal((await post(data)).status, 400);
  }
  assert.equal(claims, 0);
  const response = await post({ manualScopes: scopes, targetCategoryEdits: [edit(0, "X")],
    classifications: task.state.classifications, agentTargetClassifications: { outputs: [] } });
  assert.equal(response.status, 200);
  assert.equal(claims, 1);
  assert.equal((await response.json()).report.state.agentTargetClassifications.outputs[0].results[0].classification.category, "X");
  assert.equal(submitted.agentTargetClassifications, undefined);
  assert.deepEqual(Object.keys(submitted.classifications[0].classification), ["category"]);
  assert.deepEqual(Object.keys(submitted.classifications[0].patent), ["id"]);
});

test("旧版分支记录确认后保留原证据，清除旧评估结论，重开只采用新方案的分类", () => {
  const { needsSchemeConfirmation } = require("../../src/modules/report/domain/manual-target-categories.ts");
  const state = fixture(false);
  state.classificationV2 = { branchScopes: [{ targetId: "T1", label: "旧草案", featureIds: ["F1"], partial: true }],
    outputs: [], evidence: [], pendingParts: [{ id: "P1", featureIds: ["F1"], reason: "需选择方案" }] };
  state.conclusion = "旧报告的结论";
  state.evaluation = { authorizationProspect: "高" };
  state.authorizationBasis = [{ name: "旧依据" }];
  assert.equal(needsSchemeConfirmation(state), true);
  const saved = reportWorkflowContextSchema.parse(applyClassificationReview(state, {
    manualScopes: [scopes[0]], targetCategoryEdits: [edit(0, "X"), edit(0, "EXCLUDE", "D2")],
  }));
  assert.equal(needsSchemeConfirmation(saved), false);
  assert.deepEqual(saved.classificationV2, state.classificationV2);
  assert.equal(saved.evaluation, undefined);
  assert.equal(saved.conclusion, undefined);
  assert.equal(saved.authorizationBasis, undefined);
  assert.deepEqual(buildReportData(saved).searchResults.map(row => row.category), ["X"]);
  const changed = applyClassificationReview(saved, { targetCategoryEdits: [edit(0, "A")] });
  assert.deepEqual(buildReportData(changed).searchResults.map(row => row.category), ["A"]);
  assert.equal(buildAuthorizationBasis(changed)[0].hasXDocument, false);
});
