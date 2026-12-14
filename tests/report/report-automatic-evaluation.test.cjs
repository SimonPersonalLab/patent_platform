require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const { evaluateProposal, proposalEvaluationInputSchema } = require("../../src/modules/report/domain/proposal-grade-evaluation.ts");
const { reportEvaluationFactsSchema, buildConfirmedReportEvaluation } = require("../../src/modules/report/domain/evaluation-confirmation.ts");
const { buildAuthorizationBasis } = require("../../src/modules/report/domain/authorization-basis.ts");
const { applyTargetCategoryEdits } = require("../../src/modules/report/domain/manual-target-categories.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const point = (extra = {}) => ({ name: "发明点", hasXDocument: false, yDocumentCount: 0, yCombinationObvious: false, isCommonKnowledgeOrObvious: false, ...extra });
const input = (extra = {}) => proposalEvaluationInputSchema.parse({ isUsedOnProduct: true, enforceability: "高", isStandardEssentialPatent: false, relatedADocumentCount: 0, inventionPoints: [point()], ...extra });

for (const sep of [false, true]) for (const used of [false, true]) for (const enforceability of ["高", "低", "无"]) {
  test(`用途前景：SEP=${sep}，产品=${used}，维权性=${enforceability}`, () => {
    const result = evaluateProposal(input({ isStandardEssentialPatent: sep, isUsedOnProduct: used, enforceability }));
    assert.equal(result.usageProspect, sep ? "高" : enforceability === "无" ? "无" : used && enforceability === "高" ? "高" : "低");
  });
}
for (const count of [0, 4, 5, 6]) test(`A 类 ${count} 件的授权前景边界`, () => {
  assert.equal(evaluateProposal(input({ relatedADocumentCount: count })).authorizationProspect, count >= 5 ? "中" : "高");
});
for (const [extra, expected] of [
  [{ hasXDocument: true }, "无"], [{ isCommonKnowledgeOrObvious: true }, "无"],
  [{ yDocumentCount: 2, yCombinationObvious: true }, "低"], [{ yDocumentCount: 3, yCombinationObvious: true }, "低"],
  [{ yDocumentCount: 4, yCombinationObvious: true }, "低"], [{ yDocumentCount: 1 }, "待复核"],
  [{ yDocumentCount: 3, yCombinationObvious: false }, "待复核"], [{ requiresHumanReview: true }, "待复核"],
]) test(`授权前景证据 ${JSON.stringify(extra)}`, () => assert.equal(evaluateProposal(input({ inventionPoints: [point(extra)] })).authorizationProspect, expected));

for (const [prospect, usage, grade, type] of [
  ["高", "高", "A", "发明"], ["高", "低", "B", "发明"], ["中", "高", "B", "发明"],
  ["中", "低", "C", "发明"], ["低", "高", "C", "实用新型"], ["低", "低", "C", "实用新型"],
  ["无", "高", "不通过", "不申请专利"], ["高", "无", "不通过", "不申请专利"],
]) test(`授权${prospect}＋用途${usage} → ${grade}级、${type}`, () => {
  const data = input({ enforceability: usage === "无" ? "无" : "高", isUsedOnProduct: usage === "高", relatedADocumentCount: prospect === "中" ? 5 : 0,
    inventionPoints: [point({ hasXDocument: prospect === "无", yDocumentCount: prospect === "低" ? 2 : 0, yCombinationObvious: prospect === "低" })] });
  const result = evaluateProposal(data);
  assert.equal(result.proposalGrade, grade);
  assert.equal(result.applicationType, type);
});

test("多个发明点按最高前景汇总，低与无混合仍为低", () => {
  const low = point({ yDocumentCount: 2, yCombinationObvious: true });
  const none = point({ hasXDocument: true });
  assert.equal(evaluateProposal(input({ inventionPoints: [low, none] })).authorizationProspect, "低");
  assert.equal(evaluateProposal(input({ inventionPoints: [low, point({ relatedADocumentCount: 5 })] })).authorizationProspect, "中");
  assert.equal(evaluateProposal(input({ inventionPoints: [low, point()] })).authorizationProspect, "高");
});

test("用户只需确认两项事实，客户端提交的维权性和评级不参与新流程计算", () => {
  const facts = { proposalName: "提案", isUsedOnProduct: false, enforceability: "高", isStandardEssentialPatent: false };
  for (const field of ["isUsedOnProduct", "isStandardEssentialPatent"]) {
    const missing = { ...facts }; delete missing[field];
    assert.equal(reportEvaluationFactsSchema.safeParse(missing).success, false);
    assert.equal(reportEvaluationFactsSchema.safeParse({ ...facts, [field]: null }).success, false);
  }
  const parsed = reportEvaluationFactsSchema.parse({ ...facts, proposalGrade: "A", usageProspect: "高", authorizationProspect: "高" });
  assert.equal(parsed.enforceability, undefined);
  const result = buildConfirmedReportEvaluation(parsed, [point({ hasXDocument: true })], { ruleVersion: "test", sourceHash: "test", status: "ASSESSED", value: "高", reason: "车载结构", units: [] });
  assert.equal(result.proposalGrade, "不通过");
  assert.equal(result.usageProspect, "低");
});

function document(id, category, metrics) { return { patent: { id }, classification: { category, metrics, conclusion: "事实说明", featureMappings: [] } }; }
const state = (documents) => ({ disclosure: { inventionName: "提案" }, retrievalPlan: { features: [{ id: "F1", text: "方案一" }, { id: "F2", text: "方案二" }] }, classifications: documents });
test("逐方案下拉框改成X后，授权前景采用保存的类别，原模型A类复核理由不影响结果", () => {
  const data = state([document("D1", "REVIEW_REQUIRED"), document("D2", "REVIEW_REQUIRED")]);
  const modelDecision = { ...document("D1", "A").classification, candidateCategory: "A", requiresHumanReview: true,
    decisionAudit: { verifiedByThreeAgents: false, verificationReason: "该篇属于 A 类背景技术" } };
  const scoped = { method: "ABC", pendingParts: [], outputs: [{
    targetId: "T1", label: "液冷箱体", partial: false, results: [
      { documentId: "D1", classification: modelDecision },
      { documentId: "D2", classification: { category: "A" } },
    ],
  }] };
  const edited = applyTargetCategoryEdits(scoped, [{ targetId: "T1", documentId: "D1", category: "X" }]);
  const [basis] = buildAuthorizationBasis({ ...data, agentTargetClassifications: edited });
  assert.equal(basis.hasXDocument, true);
  assert.equal(basis.requiresHumanReview, false);
  assert.equal(basis.relatedADocumentCount, 1);
  assert.equal(evaluateProposal(input({ inventionPoints: [basis] })).authorizationProspect, "无");
  assert.equal(edited.outputs[0].results[0].classification.decisionAudit.verificationReason, "该篇属于 A 类背景技术");
});

test("同一篇文献在不同方案中按各自的下拉框类型评估", () => {
  const data = state([document("D1", "REVIEW_REQUIRED")]);
  const scoped = { method: "ABC", pendingParts: [], outputs: ["X", "A"].map((category, index) => ({
    targetId: `T${index}`, label: `方案${index + 1}`, partial: false,
    results: [{ documentId: "D1", classification: { category } }],
  })) };
  const basis = buildAuthorizationBasis({ ...data, agentTargetClassifications: scoped });
  const result = evaluateProposal(input({ inventionPoints: basis }));
  assert.deepEqual(result.inventionPointAssessments.map(item => item.prospect), ["无", "高"]);
  assert.equal(result.authorizationProspect, "高");
});

test("逐方案撤销Y成员类别后，旧组合不能继续作为有效Y组合", () => {
  const data = state([document("D1", "REVIEW_REQUIRED"), document("D2", "REVIEW_REQUIRED")]);
  const metrics = { combinationDocumentIds: ["D1", "D2"], motivationScore: "High" };
  const scoped = { method: "ABC", pendingParts: [], outputs: [{
    targetId: "T1", label: "液冷箱体", partial: false, results: ["D1", "D2"].map(documentId => (
      { documentId, classification: document(documentId, "Y", metrics).classification }
    )),
  }] };
  assert.equal(buildAuthorizationBasis({ ...data, agentTargetClassifications: scoped })[0].yDocumentCount, 2);
  const edited = applyTargetCategoryEdits(scoped, [{ targetId: "T1", documentId: "D2", category: "A" }]);
  const [basis] = buildAuthorizationBasis({ ...data, agentTargetClassifications: edited });
  assert.equal(basis.yDocumentCount, 1);
  assert.equal(basis.yCombinationObvious, false);
  assert.equal(basis.relatedADocumentCount, 1);
  assert.equal(evaluateProposal(input({ inventionPoints: [basis] })).authorizationProspect, "待复核");
});

test("多发明点只统计各自相关且去重的 A 类文献", () => {
  const documents = Array.from({ length: 6 }, (_, i) => document(`A${i}`, "A"));
  const basis = buildAuthorizationBasis(state([...documents, documents[0]]), [
    { name: "点一", featureIds: ["F1"], relatedDocumentIds: documents.map((item) => item.patent.id), commonKnowledgeEvidence: [] },
    { name: "点二", featureIds: ["F2"], relatedDocumentIds: ["A0"], commonKnowledgeEvidence: [] },
  ]);
  assert.deepEqual(basis.map((item) => item.relatedADocumentCount), [6, 1]);
  assert.equal(buildConfirmedReportEvaluation({ proposalName: "提案", isUsedOnProduct: true, enforceability: "高", isStandardEssentialPatent: false }, basis).authorizationProspect, "高");
});
test("不能遗漏特征、虚构文献或用两组不相干 Y 文件数量替代有效组合", () => {
  const data = state([document("Y1", "Y"), document("Y2", "Y")]);
  assert.throws(() => buildAuthorizationBasis(data, [{ name: "点", featureIds: ["F1"], relatedDocumentIds: [], commonKnowledgeEvidence: [] }]));
  assert.throws(() => buildAuthorizationBasis(data, [{ name: "点", featureIds: ["F1", "F2"], relatedDocumentIds: ["unknown"], commonKnowledgeEvidence: [] }]));
  const basis = buildAuthorizationBasis(data);
  assert.equal(basis[0].yCombinationObvious, false);
  assert.equal(evaluateProposal(input({ inventionPoints: basis })).authorizationProspect, "待复核");
});
test("有效 Y 组合以成员数计算，三篇组合不被当成三组组合", () => {
  const metrics = { combinationDocumentIds: ["Y1", "Y2", "Y3"], motivationScore: "High" };
  const basis = buildAuthorizationBasis(state([document("Y1", "Y", metrics), document("Y2", "Y", metrics), document("Y3", "Y", metrics)]));
  assert.equal(basis[0].yDocumentCount, 3);
  assert.equal(evaluateProposal(input({ inventionPoints: basis })).authorizationProspect, "低");
});
test("最终报告使用服务端自动结果，输出三项事实、申请类型和审核情况", () => {
  const facts = { proposalName: "自动提案", isUsedOnProduct: true, enforceability: "高", isStandardEssentialPatent: false };
  const evaluation = buildConfirmedReportEvaluation(facts, [point()]);
  const data = buildReportData({ disclosure: { inventionName: "原名" }, classifications: [], evaluationConfirmation: { ...facts, proposalGrade: "C" }, evaluation });
  assert.equal(data.proposalGrade, "A");
  assert.equal(data.applicationType, "发明");
  assert.equal(data.reviewStatus, "通过");
  assert.equal(data.isUsedOnProduct, true);
  assert.equal(data.isStandardEssentialPatent, false);
});

test("公知常识必须来自已确认分类结论的原文，不能由模型凭空声明", () => {
  const quoted = "属于公知常识的惯用手段";
  const d = document("A1", "A");
  d.classification.conclusion = quoted;
  d.classification.decisionAudit = { verifiedByThreeAgents: true };
  const mapping = [{ name: "整体方案", featureIds: ["F1", "F2"], relatedDocumentIds: ["A1"], commonKnowledgeEvidence: [{ documentId: "A1", quote: quoted }] }];
  assert.equal(buildAuthorizationBasis(state([d]), mapping)[0].isCommonKnowledgeOrObvious, true);
  d.classification.conclusion = "不属于公知常识的惯用手段";
  assert.equal(buildAuthorizationBasis(state([d]), [{ ...mapping[0], commonKnowledgeEvidence: [{ documentId: "A1", quote: d.classification.conclusion }] }])[0].isCommonKnowledgeOrObvious, false);
  d.classification.conclusion = quoted;
  assert.equal(buildAuthorizationBasis(state([d]), [{ ...mapping[0], commonKnowledgeEvidence: [{ documentId: "A1", quote: "显然属于公知常识" }] }])[0].isCommonKnowledgeOrObvious, false);
  d.classification.decisionAudit.verifiedByThreeAgents = false;
  assert.equal(buildAuthorizationBasis(state([d]), mapping)[0].isCommonKnowledgeOrObvious, false);
});

test("DOCX 评估区按标准三行展示，应用及维权事实映射为模板字段", async () => {
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const facts = { proposalName: "自动评级提案", isUsedOnProduct: true, enforceability: "高", isStandardEssentialPatent: false };
  const evaluation = buildConfirmedReportEvaluation(facts, [point({ yDocumentCount: 2, yCombinationObvious: true })]);
  const data = buildReportData({ disclosure: { inventionName: "原名称" }, evaluationConfirmation: facts, evaluation, classifications: [], conclusion: "按自动评级生成的结论" });
  const xml = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  assert.match(xml, /提案等级：C 级/);
  assert.match(xml, /授权前景-低：X-0 件，Y-0 件/);
  assert.match(xml, /用途前景-高：标准适配-×，取证难易-易，车型应用：√/);
  assert.doesNotMatch(xml, /用于产品：|维权性：|标准必要专利（SEP）：|申请类型：|审核情况：/);
  const row = xml.match(/<w:tr\b[^>]*>[\s\S]*?提案等级：[\s\S]*?<\/w:tr>/)[0].split(/<w:tr\b/).at(-1);
  assert.equal((row.match(/<w:p\b/g) || []).length, 3);
  assert.doesNotMatch(xml, /\{\{[^}]*\}\}/);
});

test("发明点识别失败不会自动产生高前景，待复核文献不被当作没有 X/Y", () => {
  const failed = buildAuthorizationBasis(state([document("A1", "A")]), undefined, true);
  assert.equal(evaluateProposal(input({ inventionPoints: failed })).authorizationProspect, "待复核");
  const pending = buildAuthorizationBasis(state([document("D1", "REVIEW_REQUIRED")]));
  assert.equal(evaluateProposal(input({ inventionPoints: pending })).authorizationProspect, "待复核");
});

test("新评估表只收集两项事实，维权性只展示系统结果及依据", () => {
  const vm = require("node:vm");
  const factsModule = require("../../src/modules/report/domain/evaluation-confirmation.ts");
  const source = fs.readFileSync("src/modules/report/components/report-evaluation-form.tsx", "utf8");
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const context = { exports: {}, require: (name) => {
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "@/modules/report/domain/evaluation-confirmation") return factsModule;
    if (name === "@/modules/report/domain/enforceability-policy") return require("../../src/modules/report/domain/enforceability-policy.ts");
    if (name === "@/shared/utils") return { cn: (...args) => args.filter(Boolean).join(" ") };
    return { Input: "input", Label: "label" };
  } };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const initial = context.exports.initialReportEvaluation;
  const tree = context.exports.ReportEvaluationForm({ value: initial, onChange() {}, authorizationBasis: [point()] });
  const radios = [];
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === "input" && node.props.type === "radio") radios.push(node.props);
    visit(node.props?.children);
  }
  visit(tree);
  assert.equal(radios.length, 4);
  assert.equal(radios.filter((radio) => radio.checked).length, 0);
  assert.deepEqual([...new Set(radios.map((radio) => radio.name))], ["report-isUsedOnProduct", "report-isStandardEssentialPatent"]);
  assert.match(JSON.stringify(tree), /系统判定/);
});
