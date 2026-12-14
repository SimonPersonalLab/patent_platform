require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateRuleClassification: validate, classificationFactIssues, classificationRules } = require("../../src/modules/report/domain/classification-policy.ts");
const references = ["D1", "D2"].map(id => ({ id, pubDate: "2024-01-01", claims: "", description: "温度传感器连接控制器。控制器调节水泵。温度信号触发调节。", drawings: "" }));
const context = { referenceDate: "2025-01-01" };
const disclosure = (featureId, covered = true) => ({ featureId, disclosureStatus: covered ? "EXPLICIT" : "NOT_FOUND", sourceType: "description", evidenceText: covered ? featureId === "F1" ? "温度传感器连接控制器" : "控制器调节水泵" : "" });
const facts = () => ({ features: [{ id: "F1" }, { id: "F2" }], documents: ["D1", "D2"].map(id => ({ id, materiallyRelevant: true, sameCoherentSolution: true, relationshipsPreserved: true, sequencePreserved: true, parameterLimitsPreserved: true, disclosures: [disclosure("F1"), disclosure("F2")], relationDisclosures: [], backgroundEvidence: [{ sourceType: "description", evidenceText: "控制器调节水泵" }] })), combinations: [] });
const novelty = () => ({ documentId: "D1", relation: "X", judgmentPath: "X_NOVELTY", combinationDocumentIds: [] });
const background = () => ({ documentId: "D1", relation: "A", judgmentPath: "A_BACKGROUND", combinationDocumentIds: [], xNoveltyEvaluated: true, xInventivenessEvaluated: true, yEvaluated: true, analysisScope: "本次两篇文献与其组合", unresolvedKeyIssues: [], aRelevanceReason: "温度传感器与控制器配合的温控技术关联", yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "本次未发现可验证结合启示" } });
const combined = () => {
  const input = facts();
  input.documents[0].disclosures[1] = disclosure("F2", false);
  input.documents[1].disclosures[0] = disclosure("F1", false);
  input.combinations = [{ documentIds: ["D1", "D2"], closestDocumentId: "D1", distinguishingFeatureIds: ["F2"], actualTechnicalProblem: "提高温度控制响应", motivationScore: "High", motivationReason: "温度信号驱动调节", motivationEvidence: [{ documentId: "D1", sourceType: "description", evidenceText: "温度信号触发调节" }], technicallyCompatible: true, teachingAway: false, hindsightDetected: false, relationDisclosures: [] }];
  return input;
};
const y = () => ({ documentId: "D1", relation: "Y", judgmentPath: "Y_COMBINATION", combinationDocumentIds: ["D1", "D2"] });

test("规则包含两条X路径、独立Y启示和A分析范围，不设分数分类阈值", () => {
  for (const term of ["X_NOVELTY", "X_INVENTIVENESS", "Y_COMBINATION", "A_BACKGROUND", "不得根据覆盖率", "二级实现作为核查上下文", "虚构正反示例"]) assert.ok(classificationRules.includes(term));
});
test("单篇说明书可独立支持X新颖性，缺少权利要求不自动失败", () => {
  const result = validate(facts(), novelty(), references, [], context);
  assert.equal(result.status, "PASS"); assert.equal(result.featureCoverageRate, 100);
});
test("覆盖率高仍不得遗漏必要特征、跨方案或丢失必要参数", () => {
  for (const change of [
    f => { f.documents[0].disclosures[1].disclosureStatus = "PARTIAL"; },
    f => { f.documents[0].sameCoherentSolution = false; },
    f => { f.documents[0].parameterLimitsPreserved = false; },
  ]) { const f = facts(); change(f); assert.equal(validate(f, novelty(), references, [], context).status, "REVIEW_REQUIRED"); }
});
test("缺失关系映射会反馈，X关系需逐项原文支持", () => {
  const f = facts();
  assert.match(classificationFactIssues(f, references, ["R1"]).D1.join("；"), /技术关系R1/);
  assert.equal(validate(f, novelty(), references, ["R1"], context).status, "REVIEW_REQUIRED");
  for (const d of f.documents) d.relationDisclosures = [{ relationId: "R1", disclosureStatus: "EXPLICIT", sourceType: "description", evidenceText: "温度信号触发调节" }];
  assert.equal(validate(f, novelty(), references, ["R1"], context).status, "PASS");
});
test("引文只能属于对应文献和字段，虚构和跨文献引文不得确认X", () => {
  const f = facts(); f.documents[0].disclosures[0].sourceType = "claims";
  assert.match(validate(f, novelty(), references, [], context).errors.join("；"), /引用无效|原文证据/);
});
test("没有明确X路径不能默认按新颖性确认，单篇创造性保留候选和人工复核", () => {
  assert.equal(validate(facts(), { ...novelty(), judgmentPath: undefined }, references, [], context).status, "REVIEW_REQUIRED");
  const decision = { ...novelty(), judgmentPath: "X_INVENTIVENESS", distinguishingFeatureIds: ["F2"], actualTechnicalProblem: "温控响应", inventiveStepReason: "单篇启示的语义分析", commonKnowledgeEvidenceIds: ["K1"] };
  const result = validate(facts(), decision, references, [], context);
  assert.ok(result.errors.some(e => e.includes("公知常识"))); assert.ok(result.errors.some(e => e.includes("人工复核")));
});
test("有效两篇Y组合需区别映射、独立贡献、实际问题和可核验启示", () => {
  assert.equal(validate(combined(), y(), references, [], context).status, "PASS");
});
test("组合完整覆盖不能代替结合启示或兼容性判断", () => {
  for (const change of [
    c => { c.motivationScore = "Low"; }, c => { c.motivationEvidence[0].evidenceText = "不存在的启示"; },
    c => { c.teachingAway = true; }, c => { c.hindsightDetected = true; }, c => { c.technicallyCompatible = false; },
    c => { c.closestDocumentId = "未知"; }, c => { c.distinguishingFeatureIds = []; }, c => { c.actualTechnicalProblem = ""; },
  ]) { const f = combined(); change(f.combinations[0]); assert.equal(validate(f, y(), references, [], context).status, "REVIEW_REQUIRED"); }
});
test("Y组合成员不能重复、凭空引用或缺少独立特征贡献", () => {
  for (const members of [["D1", "D1"], ["D1", "D3"], ["D1"]]) assert.equal(validate(combined(), { ...y(), combinationDocumentIds: members }, references, [], context).status, "REVIEW_REQUIRED");
  const f = combined(); f.documents[1].disclosures = f.documents[0].disclosures;
  assert.ok(validate(f, y(), references, [], context).errors.some(e => e.includes("独立特征贡献")));
});
test("A须有相关原文且完成X两条路径和Y分析，不是剩余文献兜底", () => {
  assert.equal(validate(combined(), background(), references, [], context).status, "PASS");
  for (const fields of [{ xNoveltyEvaluated: false }, { xInventivenessEvaluated: false }, { yEvaluated: false }, { analysisScope: "" }, { unresolvedKeyIssues: ["组合启示待查"] }]) assert.equal(validate(combined(), { ...background(), ...fields }, references, [], context).status, "REVIEW_REQUIRED");
  const f = combined(); f.documents[0].disclosures = [disclosure("F1", false), disclosure("F2", false)]; f.documents[0].backgroundEvidence = [];
  assert.equal(validate(f, background(), references, [], context).status, "REVIEW_REQUIRED");
});

test("必要特征均未找到时，有真实背景证据仍可确认A，但不能据此确认X或无证据确认A", () => {
  const f = facts();
  f.documents[0].disclosures = [disclosure("F1", false), disclosure("F2", false)];
  assert.equal(validate(f, background(), references, [], context).status, "PASS");
  assert.equal(validate(f, novelty(), references, [], context).status, "REVIEW_REQUIRED");
  f.documents[0].backgroundEvidence = [];
  assert.equal(validate(f, background(), references, [], context).status, "REVIEW_REQUIRED");
});

test("A类按实际触发字段逐项说明原因，区分模型漏填和未标记完成", () => {
  const cases = [
    [{ judgmentPath: undefined }, "模型未返回A类判断路径"],
    [{ judgmentPath: "X_NOVELTY" }, "A类判断路径不正确，应为背景或部分技术关联分析"],
    [{ xNoveltyEvaluated: false }, "X新颖性分析未标记完成"],
    [{ xNoveltyEvaluated: undefined }, "模型未返回X新颖性分析的完成标记"],
    [{ xInventivenessEvaluated: false }, "X单篇创造性分析未标记完成"],
    [{ xInventivenessEvaluated: undefined }, "模型未返回X单篇创造性分析的完成标记"],
    [{ yEvaluated: false }, "Y文献组合分析未标记完成"],
    [{ yEvaluated: undefined }, "模型未返回Y文献组合分析的完成标记"],
    [{ analysisScope: "  " }, "未说明本次分析范围（已分析的文献及组合）"],
    [{ aRelevanceReason: undefined }, "模型未提供独立的A类技术关联理由"],
    [{ aRelevanceReason: " " }, "模型未提供独立的A类技术关联理由"],
    [{ yCombinationAnalysis: undefined }, "模型未单独返回Y组合分析状态及理由"],
    [{ unresolvedKeyIssues: [" F2的连接关系仍需核实 "] }, "关键未决问题：F2的连接关系仍需核实"],
    [{ unresolvedKeyIssues: [" "] }, "模型返回了空白的关键未决事项，未说明具体问题"],
  ];
  for (const [fields, expected] of cases) {
    assert.deepEqual(validate(combined(), { ...background(), ...fields }, references, [], context).errors, [expected]);
  }
  const errors = validate(combined(), { ...background(), xNoveltyEvaluated: false, yEvaluated: undefined, unresolvedKeyIssues: ["组合启示待查", "技术关系待查"] }, references, [], context).errors;
  assert.deepEqual(errors, ["X新颖性分析未标记完成", "模型未返回Y文献组合分析的完成标记", "关键未决问题：组合启示待查", "关键未决问题：技术关系待查"]);
});

test("A类技术关联与证据问题指出具体条件及特征编号", () => {
  const f = combined();
  f.documents[0].materiallyRelevant = false;
  assert.deepEqual(validate(f, background(), references, [], context).errors, ["模型未确认该文献具有实质技术关联，不能直接确认A"]);
  f.documents[0].materiallyRelevant = true;
  f.documents[0].disclosures[0].disclosureStatus = "UNCERTAIN";
  f.documents[0].disclosures[1].disclosureStatus = "CONFLICT";
  assert.deepEqual(validate(f, background(), references, [], context).errors, ["特征F1的原文证据尚不能确认，不能直接确认A", "特征F2的证据存在冲突，不能直接确认A"]);
});

test("A类技术关联与Y组合结论分开：已决的不支持Y不是A类未决问题", () => {
  const a = { ...background(), aRelevanceReason: "该文献公开温度传感器与控制器配合的温控技术", yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "本次组合未发现针对同一技术问题的可验证结合启示" } };
  assert.equal(validate(combined(), a, references, [], context).status, "PASS");
  for (const [status, expected] of [["UNRESOLVED", "Y组合分析尚无法确定"], ["NOT_EVALUATED", "Y组合分析尚未执行"], ["SUPPORTED", "与A类候选结论冲突"]]) {
    const result = validate(combined(), { ...a, yCombinationAnalysis: { ...a.yCombinationAnalysis, status } }, references, [], context);
    assert.equal(result.status, "REVIEW_REQUIRED");
    assert.ok(result.errors.some(e => e.includes(expected)));
  }
  assert.deepEqual(validate(combined(), { ...a, unresolvedKeyIssues: ["说明书缺失，无法确认控制器连接方式"] }, references, [], context).errors, ["关键未决问题：说明书缺失，无法确认控制器连接方式"]);
  assert.match(classificationRules, /不得以“缺乏结合启示”/);
  assert.match(classificationRules, /已充分分析且结论为不支持Y时，yEvaluated应为true/);
});
test("X/Y/A不考察参考日，日期缺失、非法、同日或在后均不阻断技术分类", () => {
  for (const ctx of [{}, context, { referenceDate: "2025-02-29" }]) {
    for (const pubDate of [undefined, "", "无效日期", "2025-01-01", "2030-01-01"]) {
      const refs = references.map(r => ({ ...r, pubDate }));
      for (const [f, p] of [[facts(), novelty()], [combined(), y()], [combined(), background()]]) {
        const result = validate(f, p, refs, [], ctx);
        assert.equal(result.status, "PASS", JSON.stringify({ ctx, pubDate, p, errors: result.errors }));
        assert.equal(result.dateStatus, "NOT_APPLICABLE");
      }
    }
  }
  assert.match(classificationRules, /不考察参考日/);
});

test("公知常识不比较日期，仍须核验内容；单篇创造性继续保留人工复核", () => {
  const decision = { ...novelty(), judgmentPath: "X_INVENTIVENESS", distinguishingFeatureIds: ["F2"], actualTechnicalProblem: "温控响应", inventiveStepReason: "单篇启示", commonKnowledgeEvidenceIds: ["K1"] };
  for (const publicationDate of [undefined, "2025-02-29", "2030-01-01"]) {
    const ctx = { ...context, commonKnowledge: [{ id: "K1", text: "控制知识", confirmed: true, publicationDate }] };
    assert.deepEqual(validate(facts(), decision, references, [], ctx).errors, ["单篇创造性路径保留人工复核"]);
    assert.ok(validate(facts(), decision, references, [], { ...ctx, commonKnowledge: [{ ...ctx.commonKnowledge[0], confirmed: false }] }).errors.some(e => e.includes("公知常识依据K1未核验")));
  }
});
test("排除不能与模型已认定的实质技术关联事实冲突", () => {
  const p = { documentId: "D1", relation: "EXCLUDE", judgmentPath: "IRRELEVANT", combinationDocumentIds: [] };
  assert.equal(validate(facts(), p, references, [], context).status, "REVIEW_REQUIRED");
  const f = facts(); f.documents[0].materiallyRelevant = false;
  assert.equal(validate(f, p, references, [], {}).status, "PASS");
});
test("重复证据不虚增辅助指标，所有数值仍处于0到100范围", () => {
  const f = facts(); f.documents[0].disclosures.push(disclosure("F1"));
  const result = validate(f, novelty(), references, [], context);
  assert.equal(result.featureCoverageRate, 100); assert.equal(result.evidenceCompletenessRate, 100);
  assert.equal(result.status, "REVIEW_REQUIRED");
});
test("前端保留候选路径及校验事项，并将特征编号映射为层级编号", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ReportClassificationValidation } = require("../../src/modules/report/components/report-classification-validation.tsx");
  const markup = renderToStaticMarkup(ReportClassificationValidation({ result: { candidateCategory: "X", judgmentPath: "X_NOVELTY", ruleValidation: { status: "REVIEW_REQUIRED", errors: ["必要特征F1引用无效"] } }, displayIds: new Map([["F1", "L1-01"]]) }));
  assert.match(markup, /新颖性/); assert.match(markup, /L1-01/); assert.doesNotMatch(markup, /特征F1/);
});

test("前端展示具体A类触发项与模型未决原文，历史合并提示明确要求重新分析", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ReportClassificationValidation } = require("../../src/modules/report/components/report-classification-validation.tsx");
  const errors = validate(combined(), { ...background(), xInventivenessEvaluated: false, unresolvedKeyIssues: ["F2的控制关系待核实"] }, references, [], context).errors;
  const markup = renderToStaticMarkup(ReportClassificationValidation({ result: { candidateCategory: "A", category: "REVIEW_REQUIRED", ruleValidation: { status: "REVIEW_REQUIRED", errors } }, displayIds: new Map([["F2", "L1-02"]]) }));
  assert.match(markup, /待核对事项（2）/);
  assert.match(markup, /X单篇创造性分析未标记完成/);
  assert.match(markup, /关键未决问题：L1-02的控制关系待核实/);
  assert.doesNotMatch(markup, /特征F2|A候选尚未完成/);
  const legacy = renderToStaticMarkup(ReportClassificationValidation({ result: { category: "REVIEW_REQUIRED", ruleValidation: { status: "REVIEW_REQUIRED", errors: ["A候选尚未完成本次范围内的X/Y路径分析或存在关键未决项"] } } }));
  assert.match(legacy, /历史结果仅保存了/);
  assert.match(legacy, /请重新分析文献/);
  assert.doesNotMatch(legacy, /X新颖性分析未标记完成|X单篇创造性分析未标记完成/);
});

test("相同点保留在表格中，A 类技术关联提示通过对应文献的分类说明查看", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ClassificationTable } = require("../../src/modules/report/components/classification-table.tsx");
  const { ReportClassificationValidation } = require("../../src/modules/report/components/report-classification-validation.tsx");
  const facts = combined();
  facts.documents[0].materiallyRelevant = false;
  const ruleValidation = validate(facts, background(), references, [], context);
  const classification = { category: "REVIEW_REQUIRED", candidateCategory: "A", ruleValidation, featureMappings: [],
    comparisonSummary: { similarities: "两份材料都采用激光加工。", differences: "两份材料的基材及用途不同。" } };
  const markup = renderToStaticMarkup(ClassificationTable({
    items: [{ patent: { id: "D1", title: "界面蒸发用钛合金材料", docNumber: "CN118954675B", source: "uploaded" },
      classification }],
    onCategoryChange() {},
  }));
  assert.match(markup, /两份材料都采用激光加工/);
  assert.match(markup, /查看《界面蒸发用钛合金材料》的分类说明/);
  assert.doesNotMatch(markup, /A 类技术关联待核对|待核对事项/);
  const explanation = renderToStaticMarkup(ReportClassificationValidation({ result: classification }));
  assert.match(explanation, /A 类技术关联待核对/);
  assert.match(explanation, /确认相同点是否涉及目标方案的具体技术问题、手段或作用机制/);
  assert.doesNotMatch(explanation, /模型未确认该文献具有实质技术关联/);
});

test("旧报告中的复核理由和待核对事项以中文展示，保留专利号和技术缩写", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ReportClassificationValidation } = require("../../src/modules/report/components/report-classification-validation.tsx");
  const verificationReason = "智能体 B 将 `xInventivenessEvaluated` 标记为 `false`，且 yEvaluated=false。CN118954675B 的 SLM 工艺对应 F2，披露状态为 NOT_FOUND。";
  const errors = ["combinationAnalysisComplete 为 false", "unresolvedKeyIssues 涉及 yCombinationAnalysis.status 为 NOT_EVALUATED"];
  const result = { candidateCategory: "A", category: "REVIEW_REQUIRED",
    ruleValidation: { status: "REVIEW_REQUIRED", errors }, decisionAudit: { verificationReason } };
  const markup = renderToStaticMarkup(ReportClassificationValidation({ result, displayIds: new Map([["F2", "L1-02"]]) }));
  assert.match(markup, /将单篇创造性分析标记为尚未完成，且 Y 组合分析尚未完成/);
  assert.match(markup, /CN118954675B 的 SLM 工艺对应 L1-02，披露状态为 未找到对应披露/);
  assert.match(markup, /跨文献组合分析尚未完成/);
  assert.match(markup, /关键待核对事项 涉及 Y 组合分析状态 为 尚未分析/);
  assert.doesNotMatch(markup, /xInventivenessEvaluated|yEvaluated|false|combinationAnalysisComplete|NOT_FOUND|NOT_EVALUATED/);
  assert.equal(result.decisionAudit.verificationReason, verificationReason);
  assert.equal(result.ruleValidation.errors, errors);
});

test("显示比对内容时翻译状态标签，引用正文保留原字样", () => {
  const { formatClassificationExplanation, formatDisclosureEvidence } = require("../../src/modules/report/domain/classification-display.ts");
  const { getReportComparisonSummary } = require("../../src/modules/report/domain/comparison-summary.ts");
  assert.equal(formatDisclosureEvidence("PARTIAL: 说明书原文：SLM produces a PARTIAL pattern."), "部分披露 说明书原文：SLM produces a PARTIAL pattern.");
  assert.equal(formatClassificationExplanation("xNoveltyEvaluated: true，materiallyRelevant: false"), "X 新颖性分析已完成，实质技术关联尚未确认");
  assert.deepEqual(getReportComparisonSummary({ category: "A", comparisonSummary: { similarities: "均使用 SLM", differences: "必要结构 NOT_FOUND" } }),
    { similarities: "均使用 SLM", differences: "必要结构 未找到对应披露" });
});

test("重试确认排除后移除旧的未完成行，初筛排除仍保留原待复核结果", () => {
  const { mergeReferenceClassifications } = require("../../src/modules/report/server/reference-selection.ts");
  const { CLASSIFICATION_RULE_VERSION } = require("../../src/modules/report/domain/classification-policy.ts");
  const old = { patent: { id: "D1" }, classification: { category: "REVIEW_REQUIRED", riskFlags: ["CLASSIFICATION_INCOMPLETE"] } };
  const excluded = { patent: { id: "D1" }, classification: { category: "EXCLUDE" } };
  assert.deepEqual(mergeReferenceClassifications([old], [excluded], ["D1"]), [old]);
  const checked = { ...excluded, classification: { ...excluded.classification,
    ruleValidation: { version: CLASSIFICATION_RULE_VERSION, status: "PASS" }, decisionAudit: { verifiedByThreeAgents: true } } };
  assert.deepEqual(mergeReferenceClassifications([old], [checked], ["D1"]), []);
});

test("历史X不能覆盖重新分析发现的硬性校验失败结果", () => {
  const { mergeReferenceClassifications } = require("../../src/modules/report/server/reference-selection.ts");
  const old = [{ patent: { id: "D1" }, classification: { category: "X", metrics: { combinationDocumentIds: [] } } }];
  const next = [{ patent: { id: "D1" }, classification: { category: "REVIEW_REQUIRED", candidateCategory: "X", ruleValidation: { status: "REVIEW_REQUIRED", version: "2026-11-03-v3" } } }];
  assert.equal(mergeReferenceClassifications(old, next, ["D1"])[0], next[0]);
});
