require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const AdmZip = require("adm-zip");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  module._compile(
    ts.transpileModule(source, {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
};

const {
  extractDisclosureText,
  parseDisclosureModelResponse,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const {
  parseDocumentClassificationResponse,
  classifyEvidence,
  applyThreeAgentReview,
  buildFactualClassificationResults,
  normalizeRuleRelationships,
  classifyDocumentsRelevance,
  parseJson,
  normalizeCandidateScreening,
} = require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
const {
  normalizeIpcCodes,
} = require("../../src/modules/patent-search/server/services/patent-search/service.ts");
const { resolvePatentTextColumns } = require("../../src/modules/patents/server/repository.ts");
const {
  buildRetrievalPlan,
  filterScreenedCandidates,
} = require("../../src/modules/patent-search/server/services/retrieval-plan/service.ts");
const {
  splitUploadedPatentText,
  parseUploadedPatentFile,
} = require("../../src/modules/patents/server/services/uploaded-patent/service.ts");
const {
  summarizeFeatureComparison,
  formatPatentPublicationNumber,
} = require("../../src/modules/report/domain/comparison-summary.ts");
const {
  selectAutomaticPatentIds,
  prepareReferenceReanalysis,
  mergeReferenceClassifications,
} = require("../../src/modules/report/server/reference-selection.ts");
const { reportEvaluationConfirmationSchema, buildConfirmedReportEvaluation } = require("../../src/modules/report/domain/evaluation-confirmation.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");

function confirmedEvaluationFixture() {
  return { proposalName: "用户确认的电机方案", standardAdaptation: true, vehicleApplication: false, usageProspect: "低", authorizationProspect: "中", proposalGrade: "C" };
}

test("历史报告继续兼容原有人工评级与应用标记", () => {
  const confirmed = confirmedEvaluationFixture();
  for (const field of ["usageProspect", "authorizationProspect", "proposalGrade"]) {
    assert.equal(reportEvaluationConfirmationSchema.safeParse({ ...confirmed, [field]: "" }).success, false);
    const missing = { ...confirmed };
    delete missing[field];
    assert.equal(reportEvaluationConfirmationSchema.safeParse(missing).success, false);
  }
  assert.equal(reportEvaluationConfirmationSchema.safeParse({ ...confirmed, proposalGrade: "不适用" }).success, false);
  const result = buildConfirmedReportEvaluation(confirmed);
  assert.equal(result.usageProspect, "低");
  assert.equal(result.authorizationProspect, "中");
  assert.equal(result.proposalGrade, "C");
  assert.ok(result.ruleTrace.every((line) => line.startsWith("用户确认")));
});

test("完整报告数据保留人工评级、公开号和简短对比，兼容旧历史数据", () => {
  const state = {
    disclosure: { inventionName: "原名称" },
    strategy: { ipcCodes: ["H02K1/00"] }, generatedFormula: "TIAB=电机", reportDate: "2026/10/8",
    evaluationConfirmation: confirmedEvaluationFixture(),
    evaluationInput: { isStandardEssentialPatent: false, isUsedOnProduct: true },
    evaluation: { usageProspect: "高", authorizationProspect: "无", proposalGrade: "不通过" },
    classifications: [{ patent: { id: "D1", docNumber: "123456789", kind: "A", title: "对比电机", applicant: "申请人", pubDate: "2025/1/1" }, classification: { category: "A", featureMappings: [], comparisonSummary: { similarities: "双方设置隔磁桥", differences: "交底书增加材料限定" } } },
      { patent: { id: "D2", title: "待复核文献", docNumber: "223456789", kind: "A", applicant: "申请人", pubDate: "" }, classification: { category: "REVIEW_REQUIRED", featureMappings: [] } }],
    conclusion: "原结论",
  };
  const data = buildReportData(state, "用户修改后的结论");
  assert.equal(data.proposalName, "用户确认的电机方案");
  assert.equal(data.evaluationConfirmed, true);
  assert.equal(data.searchDate, "2026/10/8");
  assert.equal(data.standardAdaptation, true);
  assert.equal(data.vehicleApplication, false);
  assert.equal(data.usageProspect, "低");
  assert.equal(data.authorizationProspect, "中");
  assert.equal(data.proposalGrade, "C");
  assert.equal(data.conclusion, "用户修改后的结论");
  assert.equal(data.searchResults.length, 2);
  assert.equal(data.searchResults[1].category, "REVIEW_REQUIRED");
  assert.equal(data.searchResults[0].publicationNumber, "CN123456789A");
  assert.equal(data.searchResults[0].similarities, "双方设置隔磁桥");
  assert.equal(data.searchResults[0].differences, "交底书增加材料限定");
  const legacy = buildReportData({ ...state, evaluationConfirmation: undefined });
  assert.equal(legacy.proposalName, "原名称");
  assert.equal(legacy.usageProspect, "高");
  assert.equal(legacy.evaluationConfirmed, false);
});

test("DOCX 导出使用确认数据，保留结论换行且不把 XML 节点嵌入文本节点", async () => {
  const data = buildReportData({ disclosure: { inventionName: "原名称" }, evaluationConfirmation: confirmedEvaluationFixture(), reportDate: "2026/10/8", generatedFormula: "TIAB=(电机 AND 转子)", conclusion: "第一段 & <技术>\n\n第二段", classifications: [] });
  const buffer = await generateReportDocumentFromTemplate(data);
  const xml = new AdmZip(buffer).readAsText("word/document.xml");
  assert.match(xml, /用户确认的电机方案/);
  assert.match(xml, /2026\/10\/8/);
  assert.match(xml, /标准适配-√，取证难易-\/，车型应用：×/);
  assert.match(xml, /授权前景-中/);
  assert.match(xml, /用途前景-低/);
  assert.match(xml, /第一段 &amp; &lt;技术&gt;/);
  assert.match(xml, /第二段/);
  assert.doesNotMatch(xml, /<w:t(?:\s[^>]*)?>[^<]*<w:r>/);
  assert.doesNotMatch(xml, /{{[^}]+}}/);
});

test("交底书模型结果会去除代码块并归一化数组字段", () => {
  const result = parseDisclosureModelResponse(
    `\`\`\`json
    {
      "inventionName": "电池热管理方法",
      "technicalField": "新能源汽车",
      "backgroundTechnology": "现有冷却方式响应慢",
      "technicalProblem": "局部温差过大",
      "technicalSolution": "检测单体温差并控制局部冷却",
      "beneficialEffects": "提高温度一致性",
      "keyTechnicalFeatures": ["温差检测", {"feature":"局部冷却"}],
      "searchKeywords": ["电池热管理", "电池热管理", "局部冷却"],
      "ipcSuggestions": [{"ipc":"B60L", "description":"电动车辆"}]
    }
    \`\`\``,
    321,
  );
  assert.equal(result.inventionName, "电池热管理方法");
  assert.deepEqual(result.keyTechnicalFeatures, ["温差检测", "局部冷却"]);
  assert.deepEqual(result.searchKeywords, ["电池热管理", "局部冷却"]);
  assert.deepEqual(result.ipcSuggestions, [{ code: "B60L", name: "电动车辆" }]);
  assert.equal(result.sourceTextLength, 321);
});

test("交底书模型结果兼容内容块、说明文字与 data 包装", () => {
  const result = parseDisclosureModelResponse(
    [
      {
        type: "text",
        text: `已按要求提取：\n\`\`\`json\n${JSON.stringify({
          data: {
            发明名称: "图像识别方法",
            技术领域: "计算机视觉",
            背景技术: "传统识别准确率不足",
            技术问题: "复杂环境下误检",
            技术方案: "使用深度神经网络提取多尺度图像特征",
            有益效果: "提高识别准确率",
            关键技术特征: ["多尺度特征", "深度神经网络"],
            检索关键词: ["图像识别", "多尺度特征"],
            IPC建议: [{ code: "G06V", name: "图像识别" }],
          },
        })}\n\`\`\``,
      },
    ],
    456,
  );
  assert.equal(result.inventionName, "图像识别方法");
  assert.equal(result.technicalSolution, "使用深度神经网络提取多尺度图像特征");
  assert.deepEqual(result.keyTechnicalFeatures, ["多尺度特征", "深度神经网络"]);
  assert.equal(result.sourceTextLength, 456);
});

test("Mammoth 无法处理嵌套文本节点时从 DOCX XML 降级提取", async () => {
  const archive = new AdmZip();
  archive.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>一种基于<w:tab/>深度学习的图像识别方法</w:t></w:r></w:p>
          <w:p><w:r><w:t>解决复杂环境下的误检问题&amp;漏检问题</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
      "utf8",
    ),
  );
  const text = await extractDisclosureText(archive.toBuffer());
  assert.match(text, /一种基于深度学习的图像识别方法/);
  assert.match(text, /误检问题&漏检问题/);
});

test("用户上传的专利文献会按摘要、权利要求和说明书拆分", () => {
  const material = splitUploadedPatentText(
    "测试专利.docx",
    `发明名称：一种电池热管理装置
摘要
通过温差检测控制局部冷却。
权利要求书
1. 一种装置，包括温差传感器和冷却模块。
说明书
本发明用于新能源汽车电池包。
附图说明
图1为系统结构图。`,
  );
  assert.equal(material.title, "一种电池热管理装置");
  assert.match(material.abstract, /局部冷却/);
  assert.match(material.claims, /温差传感器/);
  assert.match(material.description, /新能源汽车/);
  assert.match(material.drawings, /图1/);
});

test("简短相同点和不同点区分已披露、部分披露及未确认的证据", () => {
  const shared = { targetFeature: "采用温差传感器", referenceDisclosure: "EXPLICIT：原文", assessment: "已披露" };
  const missing = { targetFeature: "局部冷却控制", referenceDisclosure: "NOT_FOUND", assessment: "未披露" };
  const summary = summarizeFeatureComparison([shared, missing]);
  assert.match(summary.similarities, /温差传感器/);
  assert.doesNotMatch(summary.similarities, /局部冷却控制/);
  assert.match(summary.differences, /局部冷却控制/);
  assert.match(summary.differences, /未见完整披露/);
  const uncertain = summarizeFeatureComparison([{ ...missing, referenceDisclosure: "UNCERTAIN：证据不足" }]);
  assert.match(uncertain.differences, /尚不能确认/);
  const partial = summarizeFeatureComparison([{ ...missing, assessment: "部分披露" }]);
  assert.match(partial.similarities, /部分/);
  assert.match(summarizeFeatureComparison([]).differences, /证据不足/);
});

test("公开号按真实编号展示，不把上传文件名当作公开号", async () => {
  assert.equal(formatPatentPublicationNumber({ docNumber: "123456789", kind: "A" }), "CN123456789A");
  assert.equal(formatPatentPublicationNumber({ docNumber: "CN123456789A", kind: "A" }), "CN123456789A");
  assert.equal(formatPatentPublicationNumber({ docNumber: "用户上传：专利.txt", source: "uploaded" }), "公开号未提供");
  const reference = await parseUploadedPatentFile({
    id: "00000000-0000-4000-8000-000000000001",
    fileName: "对比专利.txt",
    buffer: Buffer.from("CN 123456789 A\n发明名称：一种电池热管理装置\n摘要\n检测温差控制冷却。", "utf8"),
  });
  assert.equal(reference.docNumber, "CN123456789A");
});

test("事实结果保留模型生成的简短相同点与不同点", () => {
  const evidence = evidenceFixture();
  evidence.documents[0].comparisonSummary = { similarities: "均包含基础结构。", differences: "未见核心创新特征记载。" };
  const result = buildFactualClassificationResults(evidence, ["D1"], []);
  assert.deepEqual(result[0].comparisonSummary, evidence.documents[0].comparisonSummary);
});

test("旧分类缺少量化证据时降为低置信度待复核结果", () => {
  const result = parseDocumentClassificationResponse({
    text: JSON.stringify({
      category: "Y类",
      confidence: "中等",
      conclusion: "单篇文献未完整披露",
      featureMappings: [
        {
          targetFeature: "局部冷却",
          referenceDisclosure: "未记载",
          assessment: "未披露",
        },
      ],
      reviewNote: "需要结合权利要求复核",
    }),
  });
  assert.equal(result.category, "A");
  assert.equal(result.confidence, "低");
  assert.equal(result.featureMappings[0].assessment, "未披露");
});

test("分类模型漏掉属性间逗号时会先进行安全格式修复", () => {
  assert.deepEqual(
    parseJson(`\`\`\`json
      {"features": []
       "documents": []}
    \`\`\``),
    { features: [], documents: [] },
  );
});

test("摘要初筛漏写或错写文献ID时保留有效候选，不中断报告", () => {
  const screening = normalizeCandidateScreening(
    {
      documents: [
        { id: "D1", proceed: false, reason: "摘要无关" },
        { id: "unknown", proceed: true, reason: "错误ID" },
      ],
    },
    [
      { id: "D1", abstract: "无关摘要" },
      { id: "D2", abstract: "可能相关摘要" },
    ],
  );
  assert.deepEqual(
    screening.map((item) => item.id),
    ["D1", "D2"],
  );
  assert.equal(screening[0].proceed, false);
  assert.equal(screening[1].proceed, true);
  assert.match(screening[1].reason, /结果缺失或文献 ID 无效/);
});

function evidenceFixture(first = ["F1"], second = ["F2"], score = "High") {
  return {
    features: [
      { id: "F1", text: "基础特征", isInnovation: false },
      { id: "F2", text: "核心创新", isInnovation: true },
    ],
    documents: [first, second].map((ids, index) => ({
      id: `D${index + 1}`,
      confidence: "中",
      materiallyRelevant: true,
      sameCoherentSolution: true,
      relationshipsPreserved: true,
      sequencePreserved: true,
      parameterLimitsPreserved: true,
      reviewNote: "仅摘要",
      backgroundEvidence: [{ sourceType: "description", evidenceText: "同一技术问题" }],
      disclosures: ["F1", "F2"].map((featureId) => ({
        featureId,
        disclosureStatus: ids.includes(featureId) ? "EXPLICIT" : "NOT_FOUND",
        sourceType: "claims",
        evidenceText: ids.includes(featureId) ? `权利要求公开${featureId}` : "",
      })),
    })),
    combinations: [
      {
        documentIds: ["D1", "D2"],
        motivationScore: score,
        motivationReason: "同一技术问题，互补特征可结合",
        motivationType: "SAME_TECHNICAL_PROBLEM",
        motivationEvidence: [
          {
            documentId: "D1",
            sourceType: "description",
            evidenceText: "同一技术问题",
          },
        ],
        technicallyCompatible: true,
        teachingAway: false,
        hindsightDetected: false,
      },
    ],
  };
}

function sourceMap() {
  return new Map([
    [
      "D1",
      {
        claims: "权利要求公开F1 权利要求公开F2",
        description: "同一技术问题",
        drawings: "",
      },
    ],
    [
      "D2",
      {
        claims: "权利要求公开F1 权利要求公开F2",
        description: "同一技术问题",
        drawings: "",
      },
    ],
  ]);
}

test("完整单篇及核心创新重合判X，无需组合", () => {
  const [result] = classifyEvidence(
    evidenceFixture(["F1", "F2"]),
    ["D1", "D2"],
    sourceMap(),
  );
  assert.equal(result.category, "X");
  assert.equal(result.metrics.coverageRate, 100);
  assert.equal(result.metrics.combinationRequired, false);
});

test("最终分类直接采用 B 的判断，并由 C 复核", () => {
  const baseline = classifyEvidence(
    evidenceFixture(["F1", "F2"]),
    ["D1", "D2"],
    sourceMap(),
  );
  const relationships = [
    { documentId: "D1", relation: "X", combinationDocumentIds: [], reason: "完整公开" },
    { documentId: "D2", relation: "NONE", combinationDocumentIds: [], reason: "无完整关系" },
  ];
  const accepted = applyThreeAgentReview(
    baseline,
    relationships,
    new Map([["D1", "yes"], ["D2", "yes"]]),
    ["D1", "D2"],
  );
  assert.equal(accepted[0].category, "X");
  assert.equal(accepted[0].decisionAudit.verification, "yes");
  assert.equal(accepted[0].decisionAudit.verifiedByThreeAgents, true);

  const rejected = applyThreeAgentReview(
    baseline,
    relationships,
    new Map([["D1", "no"], ["D2", "yes"]]),
    ["D1", "D2"],
  );
  assert.equal(rejected[0].category, "REVIEW_REQUIRED");
  assert.match(rejected[0].riskFlags.join(","), /THREE_AGENT_RELATION_NOT_CONFIRMED/);

  const overridden = applyThreeAgentReview(
    baseline.map((item) => ({ ...item, category: "A" })),
    relationships,
    new Map([["D1", "yes"], ["D2", "yes"]]),
    ["D1", "D2"],
  );
  assert.equal(overridden[0].category, "X");
  assert.equal(overridden[1].category, "REVIEW_REQUIRED");
});

test("B 输出 A 时直接保留；C 不确认时转待复核", () => {
  const relationships = [{ documentId: "D1", relation: "A", combinationDocumentIds: [], reason: "相关背景技术" }];
  const evidence = evidenceFixture();
  const facts = buildFactualClassificationResults(evidence, ["D1"], relationships);
  assert.equal(facts[0].category, "REVIEW_REQUIRED");
  assert.equal(facts[0].metrics.coverageRate, 50);
  assert.equal(applyThreeAgentReview(facts, relationships, new Map([["D1", "yes"]]), ["D1"])[0].category, "A");
  assert.equal(applyThreeAgentReview(facts, relationships, new Map([["D1", "no"]]), ["D1"])[0].category, "REVIEW_REQUIRED");
});

test("B 的未知类别、未知组合成员及缺失输出不会伪装成有效分类", () => {
  const decisions = normalizeRuleRelationships({ relationships: [
    { documentId: "D1", relation: "Y", combinationDocumentIds: ["D1", "unknown"], reason: "错误引用" },
    { documentId: "D2", relation: "INVALID", combinationDocumentIds: [], reason: "错误类别" },
  ] }, ["D1", "D2", "D3"]);
  assert.deepEqual(decisions.map((item) => item.relation), ["REVIEW_REQUIRED", "REVIEW_REQUIRED", "REVIEW_REQUIRED"]);
});

test("初筛列表仅丢弃明确不相关文献，未确认文献保持排序继续比对", () => {
  const candidates = [{ id: "D1", score: 90 }, { id: "D2", score: 80 }, { id: "D3", score: 70 }, { id: "D4", score: 60 }];
  assert.deepEqual(filterScreenedCandidates(candidates, [
    { id: "D1", proceed: true }, { id: "D2", proceed: false }, { id: "D3", proceed: true },
  ]).map((item) => item.id), ["D1", "D3", "D4"]);
});

test("摘要为空、初筛漏判或理由不确定时保留文献继续比对", () => {
  const references = [{ id: "D1", abstract: "" }, { id: "D2", abstract: "摘要" }];
  const missing = normalizeCandidateScreening({}, references);
  assert.ok(missing.every((item) => item.proceed));
  const uncertain = normalizeCandidateScreening({ documents: [{ id: "D1", proceed: false, reason: "摘要不足，无法判断" }, { id: "D2", proceed: false, reason: "与目标没有技术关联" }] }, references);
  assert.equal(uncertain[0].proceed, true);
  assert.equal(uncertain[1].proceed, false);
});

test("旧任务未保存选择时恢复原有排序且不超过十篇", () => {
  const items = Array.from({ length: 15 }, (_, index) => ({ id: `D${index + 1}` }));
  const screening = items.map((item) => ({ id: item.id, proceed: item.id !== "D2" }));
  const selected = selectAutomaticPatentIds(items, screening);
  assert.deepEqual(selected, ["D1", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D10", "D11"]);
  assert.deepEqual(selectAutomaticPatentIds(items, []), items.slice(0, 10).map((item) => item.id));
});

test("上传文献重新分析保留勾选范围与检索材料，清除下游旧结果", () => {
  const state = {
    reportId: "report", status: "active", disclosure: {},
    searchResult: { items: [{ id: "D1" }, { id: "D2" }] },
    candidateScreening: [{ id: "D1", proceed: true }, { id: "D2", proceed: true }],
    selectedPatentIds: ["D1"],
    classifications: [{ patent: { id: "D1" }, classification: { category: "A" } }], evaluationInput: {}, evaluationConfirmation: confirmedEvaluationFixture(), reportDate: "旧日期", evaluation: {}, conclusion: "旧结论",
  };
  const uploads = [{ id: "U1" }];
  const result = prepareReferenceReanalysis(state, uploads);
  assert.deepEqual(result.selectedPatentIds, ["D1"]);
  assert.equal(result.uploadedReferences, uploads);
  assert.deepEqual(result.searchResult, state.searchResult);
  assert.equal(result.returnTo, "classification-review");
  assert.equal(result.previousClassifications, state.classifications);
  for (const field of ["classifications", "evaluationInput", "reportDate", "evaluation", "conclusion"])
    assert.equal(field in result, false);
  assert.deepEqual(result.evaluationConfirmation, state.evaluationConfirmation);
  assert.equal(state.conclusion, "旧结论");
});

test("补充分析保留原分类，排除无关上传文献，纳入相关上传文献", () => {
  const item = (id, category, combinationDocumentIds = []) => ({
    patent: { id }, classification: { category, metrics: { combinationDocumentIds } },
  });
  const old = item("D1", "A");
  const added = item("U2", "A");
  const results = mergeReferenceClassifications([old], [item("D1", "EXCLUDE"), item("U1", "EXCLUDE"), added], ["D1", "U1", "U2"]);
  assert.deepEqual(results, [old, added]);
  const combined = item("D1", "Y", ["D1", "U2"]);
  assert.equal(mergeReferenceClassifications([old], [combined, added], ["D1", "U2"])[0], combined);
  assert.deepEqual(mergeReferenceClassifications([combined, added], [item("D1", "A")], ["D1"]), [item("D1", "A")], "移除组合成员后不保留旧 Y 判断");
  assert.deepEqual(mergeReferenceClassifications([old], [item("D1", "REVIEW_REQUIRED")], ["D1"]), [item("D1", "REVIEW_REQUIRED")]);
  assert.deepEqual(mergeReferenceClassifications([old], [item("D1", "X")], ["D1"]), [item("D1", "X")], "旧 A 可更新为 X");
  const reviewed = item("D1", "REVIEW_REQUIRED");
  const { CLASSIFICATION_RULE_VERSION } = require("../../src/modules/report/domain/classification-policy.ts");
  const excluded = { ...item("D1", "EXCLUDE"), classification: { category: "EXCLUDE", ruleValidation: { version: CLASSIFICATION_RULE_VERSION, status: "PASS" }, decisionAudit: { verifiedByThreeAgents: true } } };
  assert.deepEqual(mergeReferenceClassifications([reviewed], [excluded], ["D1"]), [], "重新核对后确认排除的文献不再显示旧待复核结果");
  for (const category of ["X", "Y"]) {
    const locked = item("D1", category, category === "Y" ? ["D1", "U2"] : []);
    assert.equal(mergeReferenceClassifications([locked], [item("D1", "A"), added], ["D1", "U2"])[0], locked, "旧 X/Y 保持不变");
  }
});

test("旧报告缺少候选记录时，从原分类补回文献而不丢失", () => {
  const state = {
    disclosure: {}, searchResult: { items: [{ id: "D2" }] }, candidateScreening: [{ id: "D2", proceed: true }],
    classifications: [{ patent: { id: "D1", source: "database" }, classification: { category: "A" } }],
  };
  const result = prepareReferenceReanalysis(state, [{ id: "U1" }]);
  assert.deepEqual(result.selectedPatentIds, ["D2", "D1"]);
  assert.equal(state.searchResult.items.length, 1, "不原地修改旧报告");
});

test("检索后等待明确勾选，按所选范围比对，重试保留选篇", async () => {
  const Module = require("node:module");
  const path = require("node:path");
  const originalLoad = Module._load;
  const steps = [];
  const chain = { then(step) { steps.push(step); return this; }, commit() { return this; } };
  const filename = require.resolve("../../src/modules/report/server/workflows/report-workflow.ts");
  Module._load = function(request, parent, isMain) {
    if (request.endsWith("services/enforceability-assessment/service")) return { assessReportEnforceability: async () => ({ ruleVersion: "test", sourceHash: "test", status: "ASSESSED", value: "低", reason: "需测试获取", units: [] }) };
    if (request === "@mastra/core/workflows")
      return { createStep: (step) => step, createWorkflow: () => chain };
    const resolved = request.startsWith("@/") ? path.join(__dirname, "../..", "src", request.slice(2)) : request;
    return originalLoad.call(this, resolved, parent, isMain);
  };
  try {
    require(filename);
  } finally {
    Module._load = originalLoad;
    delete require.cache[filename];
  }
  const step = steps.find((item) => item.id === "select-report-documents");
  const context = {
    searchResult: { items: [{ id: "D1", docNumber: "CN100001A" }, { id: "D2", docNumber: "CN100002A" }] },
    candidateScreening: [{ id: "D1", proceed: true }, { id: "D2", proceed: true }],
  };
  const unexpectedSuspend = () => { throw new Error("不应要求用户选择文献"); };
  let firstPayload;
  await step.execute({ inputData: { ...context, reportId: "report" }, suspend: (payload) => { firstPayload = payload; } });
  assert.equal(firstPayload.kind, "document-selection");
  assert.equal(firstPayload.data.items.length, 2);
  const confirm = selectedPatentIds => step.execute({ inputData: context, resumeData: { decision: "approve", data: { selectedPatentIds } }, suspend: unexpectedSuspend });
  const result = await confirm(["D2"]);
  assert.deepEqual(result.selectedPatentIds, ["D2"]);
  const prior = { ...context, manualSearch: { formula: "冷却" }, retrievalPlan: { features: [] },
    disclosure: { technicalSolution: "原始交底书中的冷却方案", keyTechnicalFeatures: ["旧特征"] },
    targetClaimsText: "旧权利要求", preliminaryClassification: {}, previousClassifications: [] };
  const submitSolution = technicalSolution => step.execute({ inputData: prior, suspend: unexpectedSuspend,
    resumeData: { decision: "approve", data: { selectedPatentIds: ["D2"], technicalSolution } } });
  const unchanged = await submitSolution(undefined);
  assert.equal(unchanged.retrievalPlan, prior.retrievalPlan);
  const replacement = "根据电池模组的温度变化调节各并联支路中的冷却液流量。";
  const changed = await submitSolution(replacement);
  assert.deepEqual(changed.selectedPatentIds, ["D2"]);
  assert.equal(changed.disclosure.technicalSolution, replacement);
  assert.deepEqual(changed.disclosure.keyTechnicalFeatures, []);
  for (const key of ["retrievalPlan", "targetClaimsText", "candidateScreening", "preliminaryClassification", "previousClassifications"])
    assert.equal(changed[key], undefined);
  for (const ids of [undefined, [], ["D2", "D2"], ["other"]]) await assert.rejects(confirm(ids));
  const reanalysis = await step.execute({ inputData: { ...result, returnTo: "classification-review" }, suspend: unexpectedSuspend });
  assert.deepEqual(reanalysis.selectedPatentIds, ["D2"]);
  const uploadsOnly = await step.execute({ inputData: { ...context, selectedPatentIds: [], returnTo: "classification-review" }, suspend: unexpectedSuspend });
  assert.deepEqual(uploadsOnly.selectedPatentIds, []);
  const review = steps.find((item) => item.id === "review-report-classifications");
  const classify = steps.find((item) => item.id === "classify-report-documents");
  const relevanceService = require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
  const materialService = require("../../src/modules/patents/server/repository.ts");
  const oldClassify = relevanceService.classifyDocumentsRelevance;
  const oldCompareEvidence = relevanceService.compareDocumentsEvidence;
  const oldMaterials = materialService.getPatentComparisonMaterials;
  const perTargetService = require("../../src/modules/report/server/classification-v2.ts");
  const oldPerTarget = perTargetService.classifyTargetsV2;
  const retainedRelations = [{ id: "R1", fromId: "F1", toId: "F2", description: "温度检测结果用于控制冷却模块", sourceIds: [], sourceStatus: "UNLOCATED" }];
  let forwardedRelations;
  let forwardedPreliminary;
  let forwardedFeatureContext;
  relevanceService.classifyDocumentsRelevance = async (...args) => { forwardedRelations = args[6]; forwardedPreliminary = args[7]?.preliminaryClassification; forwardedFeatureContext = args[7]?.featureContext; throw new Error("模型 JSON 输出不合格"); };
  materialService.getPatentComparisonMaterials = async () => new Map();
  try {
    const preliminary = { method: "retrieval-feature-count", documents: [{ id: "D1", category: "Y" }] };
    const featureContext = [{ id: "F1", text: "温度反馈控制机制", hierarchyLevel: "L1", citations: [{ sourceId: "S1", quote: "温度超过35℃时启动水泵" }] }, { id: "F2", text: "充电状态下启动水泵", hierarchyLevel: "L2", parentFeatureId: "F1" }];
    const retained = await classify.execute({ inputData: { ...context, preliminaryClassification: preliminary, selectedPatentIds: ["D1", "D2"], disclosure: { technicalSolution: "电机整体技术方案与结构特征用于测试分类异常时保留文献", keyTechnicalFeatures: [] }, retrievalPlan: { features: [], targetStructure: { features: featureContext, schemeGroups: [], alternatives: [], targets: [], relations: retainedRelations } } } });
    assert.equal(retained.classifications.length, 2);
    assert.ok(retained.classifications.every((item) => item.classification.category === "REVIEW_REQUIRED"));
    assert.equal(forwardedRelations, retainedRelations, "隐藏的关系仍从工作流传给分类服务，不因存在关系而阻断模型调用");
    assert.equal(forwardedPreliminary, preliminary, "程序初判随工作流传入最终模型确认，不代替模型的原文与关系核查");
    assert.equal(forwardedFeatureContext, featureContext, "一级原文中的数值限定及二级实现一起传入模型，不依赖parameters字段");
    const technicalSolution = "在电池两端分别设置温度探头，按实测温差控制液冷流量。";
    relevanceService.classifyDocumentsRelevance = async (_target, refs, _claims, screening, features) => {
      assert.deepEqual(refs.map(ref => ref.id), ["D2"]);
      assert.deepEqual([...screening.keys()], ["D2"]);
      assert.equal(features[0].id, "F1");
      assert.equal(features[0].text, technicalSolution);
      return [{ category: "EXCLUDE", conclusion: "未涉及温差控制" }];
    };
    const direct = await classify.execute({ inputData: {
      ...result, manualSearch: { formula: "电池" }, disclosure: { technicalSolution, keyTechnicalFeatures: [] },
    } });
    assert.deepEqual(direct.classifications, []);
    assert.equal(direct.excludedSearchPatents[0].id, "D2");
    assert.equal(direct.excludedSearchPatents[0].reason, "未涉及温差控制");
    const routingInput = {
      ...context, selectedPatentIds: ["D1", "D2"],
      disclosure: { technicalSolution: "温度反馈控制", keyTechnicalFeatures: [] },
      retrievalPlan: { features: [], targetStructure: {
        features: featureContext, schemeGroups: [], alternatives: [], relations: [],
        targets: [{ id: "T1", featureIds: ["F1"], relationIds: [] }],
      } },
    };
    const calls = [];
    perTargetService.classifyTargetsV2 = async () => {
      calls.push("逐方案");
      return { outputs: [], evidence: [] };
    };
    relevanceService.classifyDocumentsRelevance = async () => {
      calls.push("整体");
      return [{ category: "A" }, { category: "REVIEW_REQUIRED" }];
    };
    const overall = await classify.execute({ inputData: { ...routingInput, claimParseIssues: ["旧版解析异常"] } });
    assert.equal(overall.claimParseIssues, undefined, "重新比对后清除过期的解析提醒");
    assert.deepEqual(calls, ["整体"]);
    assert.equal(overall.classificationV2, undefined);
    calls.length = 0;
    relevanceService.classifyDocumentsRelevance = async () => {
      calls.push("整体");
      return [{ category: "REVIEW_REQUIRED" }, { category: "REVIEW_REQUIRED" }];
    };
    const fallback = await classify.execute({ inputData: routingInput });
    assert.deepEqual(calls, ["整体"], "智能体待复核不能回退到已停用的V2流程");
    assert.equal(fallback.classificationV2, undefined);
    const { prepareFeatureSchemeReview } = require("../../src/modules/report/server/branch-targets.ts");
    const source = "储能模块采用电容器件或高速锂电池。";
    const targetStructure = {
      sourceIds: ["S1"], sourceBlocks: [{ id: "S1", text: source, locator: "技术方案" }],
      features: [{ id: "F1", text: source, sourceIds: ["S1"], type: "CORE", attributionStatus: "UNRESOLVED" }],
      schemeGroups: [], memberships: [], alternatives: [], relations: [], targets: [],
    };
    const retrievalPlan = await prepareFeatureSchemeReview({ ...routingInput.retrievalPlan, targetStructure }, async (_prompt, schema) =>
      schema.parse({ items: [{ id: "LOCAL-F1", status: "ALTERNATIVES", reason: "任选其一", sourceId: "S1", quote: source,
        localChoice: { replaceText: "电容器件或高速锂电池", terms: ["电容器件", "高速锂电池"] } }] }));
    const compared = [];
    relevanceService.classifyDocumentsRelevance = async (_targetText, documents, _claims, _screening, features) => {
      compared.push(features.map(feature => feature.text));
      return documents.map(() => ({ category: "A" }));
    };
    const branched = await classify.execute({ inputData: { ...routingInput, retrievalPlan } });
    assert.deepEqual(compared, [["储能模块采用电容器件。"], ["储能模块采用高速锂电池。"]]);
    assert.equal(branched.agentTargetClassifications.outputs.length, 2);
    assert.deepEqual(branched.agentTargetClassifications.pendingParts, []);
    compared.length = 0;
    const evidenceCalls = [];
    relevanceService.compareDocumentsEvidence = async (_targetText, documents, features) => {
      evidenceCalls.push({ documentIds: documents.map(document => document.id), features: features.map(feature => feature.text) });
      return documents.map(() => ({
        ...relevanceService.createReviewRequiredResult(),
        featureMappings: [{ targetFeature: features[0].text, referenceDisclosure: "EXPLICIT：来源原文", assessment: "已披露" }],
      }));
    };
    const historical = await classify.execute({ inputData: { ...routingInput, retrievalPlan: { ...retrievalPlan, schemeReview: undefined } } });
    assert.deepEqual(compared, []);
    assert.ok(historical.classifications.every(item => item.classification.category === "REVIEW_REQUIRED"));
    assert.ok(historical.classifications.every(item => item.classification.featureMappings.length === 1));
    assert.deepEqual(evidenceCalls, [{ documentIds: ["D1", "D2"], features: [source] }]);

    const extra = { id: "F2", text: "控制器根据负载调整功率。", sourceIds: ["S1"], type: "CORE", attributionStatus: "UNRESOLVED" };
    const unclearStructure = { ...targetStructure,
      sourceBlocks: [{ id: "S1", text: `权利要求1：${source}\n权利要求2：${extra.text}`, locator: "权利要求书" }],
      features: [...targetStructure.features, extra, { ...extra, id: "F3", text: "在额定负载下调节", hierarchyLevel: "L2", parentFeatureId: "F2" }],
    };
    const unresolved = await prepareFeatureSchemeReview({ ...retrievalPlan, targetStructure: unclearStructure }, async (_prompt, schema) =>
      schema.parse({ items: [
        { id: "CLAIM-SCOPE", status: "UNCERTAIN", reason: "权利要求归属待核对" },
        { id: "LOCAL-F1", status: "ALTERNATIVES", reason: "择一", sourceId: "S1", quote: source,
          localChoice: { replaceText: "电容器件或高速锂电池", terms: ["电容器件", "高速锂电池"] } },
      ] }));
    const checked = await classify.execute({ inputData: { ...routingInput, retrievalPlan: unresolved } });
    assert.deepEqual(checked.agentTargetClassifications.outputs, []);
    assert.equal(checked.agentTargetClassifications.evidenceOnly, true);
    assert.equal(checked.agentTargetClassifications.pendingParts[0].id, "CLAIM-SCOPE");
    assert.deepEqual(evidenceCalls.at(-1), { documentIds: ["D1", "D2"],
      features: ["储能模块采用电容器件。", "储能模块采用高速锂电池。", extra.text] });
    assert.deepEqual(compared, [], "未解决的方案归属不能进入整套分类");
    const approved = await review.execute({ inputData: checked, resumeData: {
      decision: "approve", data: { classifications: [{ ...checked.classifications[0], classification: { category: "X" } }] },
    } });
    assert.equal(approved.classifications, checked.classifications);
    const confirmedScope = await review.execute({ inputData: checked, resumeData: {
      decision: "approve", data: {
        manualScopes: [{ targetId: "manual:1", label: "电容方案", description: "", features: ["储能模块采用电容器件。"], partIds: ["CLAIM-SCOPE"] }],
        targetCategoryEdits: [{ targetId: "manual:1", documentId: "D1", category: "X" }],
      },
    } });
    assert.equal(confirmedScope.agentTargetClassifications.evidenceOnly, undefined);
    assert.deepEqual(confirmedScope.agentTargetClassifications.outputs[0].results.map(row => row.classification.category),
      ["X", "REVIEW_REQUIRED"]);
    assert.equal(confirmedScope.agentTargetClassifications.outputs[0].results[0].classification.featureMappings[0].referenceDisclosure,
      "EXPLICIT：来源原文");
    const mixed = await classify.execute({ inputData: { ...routingInput, retrievalPlan: unresolved,
      targetClaimsText: "1. 一种温度反馈控制器，根据实测温度调节充电电流。\n2. 根据权利要求1至3任一项所述的控制器，还包括负载采样电路。",
    } });
    assert.equal(mixed.agentTargetClassifications.evidenceOnly, true);
    assert.equal(mixed.agentTargetClassifications.outputs.length, 1);
    assert.equal(mixed.agentTargetClassifications.outputs[0].targetId, "C1");
    assert.equal(mixed.agentTargetClassifications.outputs[0].results[0].classification.category, "A");
    assert.match(mixed.claimParseIssues[0], /权利要求2/);
  } finally {
    relevanceService.classifyDocumentsRelevance = oldClassify;
    relevanceService.compareDocumentsEvidence = oldCompareEvidence;
    materialService.getPatentComparisonMaterials = oldMaterials;
    perTargetService.classifyTargetsV2 = oldPerTarget;
  }
  const confirmStrategy = steps.find((item) => item.id === "confirm-report-strategy");
  const formulaSearch = steps.find((item) => item.id === "search-report-patents");
  const patentService = require("../../src/modules/patent-search/server/services/patent-search/service.ts");
  const originalSearch = patentService.searchPatents;
  const queries = [];
  patentService.searchPatents = async (params) => { queries.push(params); return { items: [], total: 0 }; };
  try {
    const formula = '(H02K1/00 OR H02K1/27) AND ("电机" OR "电动机") AND ("磁桥")';
    const result = await formulaSearch.execute({ inputData: {
      strategy: { topic: "电机", keywords: ["电机", "磁桥"], ipcCodes: ["H02K1/00"] },
      generatedFormula: formula, retrievalPlan: { routes: [{ purpose: "TOPIC" }, { purpose: "SEMANTIC" }], features: [] },
    } });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].formula, formula);
    assert.deepEqual(queries[0].keywords, []);
    assert.deepEqual(queries[0].ipcCodes, []);
    assert.equal(result.manualSearch.exploration.mode, "hybrid");
    assert.equal(result.retrievalRounds.length, 1);
    assert.equal(result.searchResult.total, 0, "零命中不触发多路或宽松检索");
  } finally { patentService.searchPatents = originalSearch; }
  const previewFormula = 'TIAB=(("电机" OR "电动机") AND ("转子"))';
  const confirmation = {
    inputData: { disclosure: { inventionName: "电机", technicalField: "电机", technicalSolution: "电机包括转子", keyTechnicalFeatures: ["转子"] } },
    resumeData: { decision: "approve", data: { strategy: { topic: "电机", keywords: ["电机", "转子"], ipcCodes: [] }, generatedFormula: previewFormula } },
  };
  const confirmedStrategy = await confirmStrategy.execute(confirmation);
  assert.equal(confirmedStrategy.generatedFormula, previewFormula, "保留用户预览并确认的检索式，不再次调用模型改写");
  const prepareStrategy = steps.find((item) => item.id === "prepare-report-strategy");
  const returningState = { ...confirmedStrategy, returnTo: "strategy" };
  const returned = await prepareStrategy.execute({ inputData: returningState });
  assert.equal(returned.strategy, confirmedStrategy.strategy);
  assert.equal(returned.generatedFormula, previewFormula);
  const legacyReturned = await prepareStrategy.execute({ inputData: { ...returningState, retrievalPlan: undefined } });
  assert.ok(legacyReturned.retrievalPlan);
  assert.equal(legacyReturned.generatedFormula, previewFormula, "旧任务缺少计划也不应重新生成策略");
  await assert.rejects(() => confirmStrategy.execute({ ...confirmation, resumeData: { decision: "approve", data: { ...confirmation.resumeData.data, generatedFormula: "TIAB=(" } } }));
  let pending;
  await review.execute({ inputData: { ...result, reportId: "report", classifications: [] }, suspend: (payload) => { pending = payload; } });
  assert.equal(pending.kind, "classification-review");
  const collect = steps.find((item) => item.id === "collect-report-evaluation-input");
  const evaluated = steps.find((item) => item.id === "evaluate-report-proposal");
  const final = steps.find((item) => item.id === "confirm-final-report");
  const confirmed = { proposalName: "新提案", isUsedOnProduct: true, isStandardEssentialPatent: false };
  const evaluationState = { ...result, disclosure: { inventionName: "原名称" }, classifications: [{ patent: { id: "D1" }, classification: { category: "X" } }] };
  const prepared = await collect.execute({ inputData: evaluationState, resumeData: { decision: "approve", data: { evaluationConfirmation: confirmed } } });
  assert.deepEqual(prepared.evaluationConfirmation, confirmed);
  const forged = await collect.execute({ inputData: prepared, resumeData: { decision: "approve", data: { evaluationConfirmation: { ...confirmed, enforceability: "高" }, enforceabilityAssessment: { value: "高" } } } });
  assert.equal(forged.enforceabilityAssessment.value, "低");
  assert.equal(forged.evaluationConfirmation.enforceability, undefined);
  await assert.rejects(() => collect.execute({ inputData: prepared, resumeData: { decision: "approve", data: { evaluationConfirmation: confirmedEvaluationFixture() } } }));
  const rated = await evaluated.execute({ inputData: prepared });
  assert.equal(rated.evaluation.authorizationProspect, "无");
  assert.equal(rated.evaluation.proposalGrade, "不通过");
  await final.execute({ inputData: { ...rated, conclusion: "草稿结论" }, suspend: (payload) => { pending = payload; } });
  assert.equal(pending.kind, "final-report");
  assert.equal(pending.data.classifications.length, 1);
  assert.deepEqual(pending.data.evaluationConfirmation, confirmed);
  const completed = await final.execute({ inputData: { ...rated, conclusion: "草稿结论" }, resumeData: { decision: "approve", data: { conclusion: "人工确认结论" } } });
  assert.equal(completed.status, "completed");
  assert.equal(completed.conclusion, "人工确认结论");
  assert.deepEqual(completed.evaluationConfirmation, confirmed);
  await assert.rejects(() => final.execute({ inputData: { ...rated, evaluationConfirmation: undefined }, resumeData: { decision: "approve", data: { conclusion: "仍未人工确认评级" } } }));
});

// 事实首轮改为逐篇调用，再单独核查组合；B/C测试仍使用相同语义事实。
function classificationFixtureModel(responses, prompts) {
  let decision = 1;
  return async prompt => {
    prompts.push(prompt);
    if (prompt.includes("你是专利技术特征证据提取员")) {
      const metadata = JSON.parse(prompt.split("对比文献元数据：")[1].split("\n")[0]);
      assert.equal(metadata.length, 1);
      const facts = structuredClone(responses[0]);
      facts.documents = facts.documents.filter(d => d.id === metadata[0].id);
      facts.combinations = [];
      return patentResponse(facts);
    }
    if (prompt.includes("你是证据局部修复员")) return patentResponse({ documents: [] });
    if (prompt.includes("你是跨文献结合依据提取员"))
      return patentResponse({ analysisComplete: true, combinations: responses[0].combinations || [] });
    const response = responses[decision++];
    if (response instanceof Error) throw response;
    assert.ok(response, "不得无限重试或调用未预期的模型阶段");
    return patentResponse(response);
  };
}

test("正式分类先由B/C判断，程序仍会拒绝关系和结论不自洽的自动确认", async () => {
  const prompts = [];
  const facts = evidenceFixture(["F1", "F2"], ["F2"]);
  for (const document of facts.documents) document.relationDisclosures = [{ relationId: "R1", disclosureStatus: "NOT_FOUND", evidenceText: "" }, { relationId: "R-UNKNOWN", disclosureStatus: "NOT_FOUND", evidenceText: "" }];
  const relations = [{ id: "R1", fromId: "F1", toId: "F2", description: "温度检测结果驱动冷却模块联动", sourceIds: [], citations: [], sourceStatus: "UNLOCATED", uncertainty: "关系引用尚未定位" }];
  const preliminary = { method: "retrieval-feature-count", documents: [{ id: "D1", category: "X", featureIds: ["F1", "F2"] }] };
  const responses = [facts, { relationships: [
    { documentId: "D1", relation: "A", combinationDocumentIds: [], reason: "B 判断为相关背景", aRelevanceReason: "相关温控技术", yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "已完成本次组合分析，未发现具体结合启示" } },
    { documentId: "D2", relation: "EXCLUDE", combinationDocumentIds: [], reason: "B 判断无实质关联" },
  ] }, { verdicts: [{ documentId: "D1", answer: "yes" }, { documentId: "D2", answer: "yes" }] }];
  await withPatentMock(classificationFixtureModel(responses, prompts), async () => {
    const references = [...sourceMap()].map(([id, source]) => ({ id, ...source, abstract: "摘要", availableSections: ["claims", "description"] }));
    const screening = new Map(references.map((item) => [item.id, { id: item.id, proceed: true, reason: "初筛通过", matchedFeatureIds: [] }]));
    const results = await classifyDocumentsRelevance("电池温度检测与冷却模块联动控制的完整技术方案", references, undefined, screening, undefined, new Map(), relations, { preliminaryClassification: preliminary });
    assert.deepEqual(results.map((item) => item.category), ["REVIEW_REQUIRED", "REVIEW_REQUIRED"]);
    assert.deepEqual(results.map(item => item.candidateCategory), ["A", "EXCLUDE"]);
    assert.equal(results[0].ruleValidation.dateStatus, "NOT_APPLICABLE");
    assert.ok(results[0].ruleValidation.errors.every(error => !/日期|参考日/.test(error)));
    assert.ok(results[0].ruleValidation.errors.some(error => error.includes("技术关系")));
    assert.equal(results[0].metrics.coverageRate, 100);
    assert.equal(prompts.length, 5);
    assert.ok(prompts.every(prompt => prompt.includes(JSON.stringify(relations))), "A/B/C 都接收完整关系描述、端点及不确定状态");
    assert.ok(prompts.slice(3).every(prompt => prompt.includes(JSON.stringify(preliminary))), "A/B/C 都接收程序初判，最终按全文事实和技术关系确认");
    assert.ok(prompts.filter(prompt => !prompt.includes("你是跨文献结合依据提取员")).every(prompt => prompt.includes("关系候选不等于已核实事实")));
    assert.match(prompts[3], /智能体 B/);
    assert.match(prompts[0], /特征分散在彼此独立的权利要求或不同实施例/);
    assert.match(prompts[3], /该篇证据状态清单/);
    assert.match(prompts[3], /不能把NOT_FOUND、UNCERTAIN、CONFLICT的特征写成已公开/);
    assert.match(prompts[3], /A写judgmentPath/);
    assert.match(prompts[4], /智能体 C/);
    assert.match(prompts[4], /复核采用实质影响原则/);
    assert.match(prompts[4], /即使全部必要特征均为NOT_FOUND/);
    assert.match(prompts[4], /不要求全部特征出现在同一权利要求或同一段落/);
    assert.match(prompts[4], /明确互斥、缺少必要特征或配合关系仍应否决/);
    assert.match(prompts[4], /若A关联理由引用NOT_FOUND等未证实特征|A的关联理由若把NOT_FOUND等未证实特征/);
    assert.doesNotMatch(prompts[4], /硬规则基线/);
    assert.doesNotMatch(results[0].reviewNote, /硬规则引擎裁决/);
  });
});

async function runClassificationFixture(facts, references, responses, check) {
  const prompts = [];
  await withPatentMock(classificationFixtureModel(responses, prompts), async () => {
    const screening = new Map(references.map((item) => [item.id, {
      id: item.id, proceed: true, reason: "初筛通过", matchedFeatureIds: [],
    }]));
    const results = await classifyDocumentsRelevance(
      "电池温度检测与冷却模块联动控制的完整技术方案",
      references, undefined, screening,
      undefined, new Map(), [], { referenceDate: "2026-01-01" },
    );
    await check(results, prompts);
  });
}

function classificationReferences() {
  return [...sourceMap()].map(([id, source]) => ({
    id, ...source, pubDate: "2024-01-01", abstract: "摘要", availableSections: ["claims", "description"],
  }));
}

test("完整A/B/C分类链不考察缺失公开日或历史参考日，证据充分可确认A", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const responses = [facts, classificationDecisions("A", "A"), confirmedClassifications];
  const prompts = [];
  await withPatentMock(classificationFixtureModel(responses, prompts), async () => {
    const references = classificationReferences().map(reference => ({ ...reference, pubDate: "" }));
    const screening = new Map(references.map(item => [item.id, { id: item.id, proceed: true, reason: "通过", matchedFeatureIds: [] }]));
    const results = await classifyDocumentsRelevance("电池温度检测与冷却模块联动控制的完整技术方案", references, undefined, screening, facts.features, new Map(), [], { referenceDate: "2020-01-01" });
    assert.deepEqual(results.map(item => item.category), ["A", "A"]);
    assert.ok(results.every(item => item.ruleValidation.status === "PASS" && item.ruleValidation.dateStatus === "NOT_APPLICABLE"));
    assert.equal(prompts.length, 5);
    assert.ok(prompts.every(prompt => !/"referenceDate"|"dates"|程序事实校验与日期上下文/.test(prompt)));
  });
});

test("补充分析复用已编号特征，即使模型返回空 features 也保留有效证据", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const features = facts.features.map((item) => ({ ...item }));
  facts.features = [];
  const responses = [facts, classificationDecisions("A", "A"), confirmedClassifications];
  const prompts = [];
  await withPatentMock(classificationFixtureModel(responses, prompts), async () => {
    const references = classificationReferences();
    const screening = new Map(references.map((item) => [item.id, { id: item.id, proceed: true, reason: "通过", matchedFeatureIds: [] }]));
    const results = await classifyDocumentsRelevance("电池温度检测与冷却模块联动控制的完整技术方案", references, undefined, screening, features, new Map(), [], { referenceDate: "2026-01-01" });
    assert.equal(results[0].category, "A");
    assert.equal(results[0].metrics.coverageRate, 100);
    assert.equal(results[0].featureMappings.length, features.length);
    assert.equal(prompts.length, 5);
  });
});

test("旧 X/Y 不进入 B/C 重判，其他文献可引用其事实参与新组合", async () => {
  const references = classificationReferences();
  const screening = new Map(references.map((item) => [item.id, { id: item.id, proceed: true, reason: "通过", matchedFeatureIds: [] }]));
  for (const category of ["X", "Y"]) {
    const fixed = { category, conclusion: "原有已确认结论", metrics: { combinationDocumentIds: category === "Y" ? ["D1", "D2"] : [] } };
    const facts = evidenceFixture(["F1"], ["F2"]);
    const responses = [facts, { relationships: [classificationDecisions("X", "A").relationships[1]] }, { verdicts: [{ documentId: "D2", answer: "yes" }] }];
    const prompts = [];
    await withPatentMock(classificationFixtureModel(responses, prompts), async () => {
      const results = await classifyDocumentsRelevance("电池温度检测与冷却模块联动控制的完整技术方案", references, undefined, screening, facts.features, new Map([["D1", fixed]]), [], { referenceDate: "2026-01-01" });
      assert.equal(results[0], fixed);
      assert.equal(results[1].category, "A");
      assert.match(prompts[3], /输入文献 ID：\["D2"\]/);
      assert.match(prompts[3], /可用于组合的全部文献 ID：\["D1","D2"\]/);
      assert.match(prompts[4], /输入文献 ID：\["D2"\]/);
    });
  }
});

function classificationDecisions(first = "X", second = "A") {
  return { relationships: [first, second].map((relation, index) => ({
    documentId: `D${index + 1}`, relation, combinationDocumentIds: [], reason: "依据可回查事实分类",
    judgmentPath: relation === "X" ? "X_NOVELTY" : relation === "Y" ? "Y_COMBINATION" : relation === "EXCLUDE" ? "IRRELEVANT" : "A_BACKGROUND",
    xNoveltyEvaluated: true, xInventivenessEvaluated: true, yEvaluated: true,
    analysisScope: "已评价本次输入的两篇文献及其组合", unresolvedKeyIssues: [],
    ...(relation === "A" ? { aRelevanceReason: "双方具有温度检测与冷却控制的技术关联", yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "本次组合分析未发现具体结合启示" } } : {}),
  })) };
}

test("事实提取漏掉文献时，即使后续返回排除也保留为待复核", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  facts.documents = facts.documents.filter((item) => item.id !== "D2");
  await runClassificationFixture(facts, classificationReferences(), [facts, classificationDecisions("A", "EXCLUDE"), confirmedClassifications], (results) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[0].candidateCategory, "A");
    assert.ok(results[0].riskFlags.includes("COMBINATION_ANALYSIS_INCOMPLETE"));
    assert.equal(results[1].category, "REVIEW_REQUIRED");
    assert.equal(results[1].requiresHumanReview, true);
  });
});

test("只有摘要缺少全文时不按排除结果隐藏文献", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const references = classificationReferences().map((item) => ({ ...item, claims: "", description: "", drawings: "", availableSections: [] }));
  await runClassificationFixture(facts, references, [facts, classificationDecisions("EXCLUDE", "EXCLUDE"), confirmedClassifications], (results) => {
    assert.ok(results.every((item) => item.category === "REVIEW_REQUIRED"));
  });
});

const confirmedClassifications = {
  verdicts: [{ documentId: "D1", answer: "yes" }, { documentId: "D2", answer: "yes" }],
};

test("A类只使用技术关联理由，已决Y否定结论独立保存且不触发复核", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const decisions = classificationDecisions("A", "A");
  for (const item of decisions.relationships) {
    item.aRelevanceReason = "双方采用温度检测与冷却模块配合的控制技术";
    item.reason = "未发现可验证结合启示，不满足Y";
    item.yCombinationAnalysis = { status: "NOT_SUPPORTED", reason: "本次组合未发现可验证结合启示" };
  }
  await runClassificationFixture(facts, classificationReferences(), [facts, decisions, confirmedClassifications], (results, prompts) => {
    assert.equal(prompts.length, 5);
    for (const result of results) {
      assert.equal(result.category, "A");
      assert.equal(result.conclusion, "双方采用温度检测与冷却模块配合的控制技术");
      assert.equal(result.classificationReasoning.yCombinationAnalysis.reason, "本次组合未发现可验证结合启示");
      assert.deepEqual(result.classificationReasoning.unresolvedKeyIssues, []);
      assert.deepEqual(result.ruleValidation.errors, []);
      const { documentClassificationResultSchema } = require("../../src/modules/report/contracts/classification.ts");
      assert.deepEqual(documentClassificationResultSchema.parse(result).classificationReasoning, result.classificationReasoning);
    }
    assert.match(prompts[3], /不得填入unresolvedKeyIssues/);
    assert.match(prompts[4], /已完成分析后不支持Y的结论写成关键未决问题/);
  });
});

test("即使C首轮同意，也会纠正误填到A未决项的Y否定结论，再次复核后确认", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const initial = classificationDecisions("A", "A");
  initial.relationships[0].unresolvedKeyIssues = ["该文献与其他文献缺乏针对相同具体技术问题的可验证结合启示"];
  const revised = classificationDecisions("A", "A");
  revised.relationships[0].aRelevanceReason = "双方均采用温度信号控制冷却模块";
  revised.relationships[0].yCombinationAnalysis = { status: "NOT_SUPPORTED", reason: initial.relationships[0].unresolvedKeyIssues[0] };
  await runClassificationFixture(facts, classificationReferences(), [facts, initial, confirmedClassifications, revised, { verdicts: [{ documentId: "D1", answer: "yes" }] }], (results, prompts) => {
    assert.equal(prompts.length, 7);
    assert.ok(results.every(result => result.category === "A"));
    assert.equal(results[0].conclusion, "双方均采用温度信号控制冷却模块");
    assert.equal(results[0].classificationReasoning.yCombinationAnalysis.status, "NOT_SUPPORTED");
    assert.deepEqual(results[0].ruleValidation.errors, []);
    assert.match(prompts[5], /不要把判定Y的理由归类到判定A的理由/);
    assert.match(prompts[6], /输入文献 ID：\["D1"\]/);
  });
});

test("真实证据缺失即使包含缺乏结合启示的字样也不会被程序删掉或自动判A", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const decisions = classificationDecisions("A", "A");
  const issue = "缺乏结合启示的原文材料，说明书未获取，无法判断参数辨识能否用于目标控制器";
  decisions.relationships[0].aRelevanceReason = "双方涉及电机控制技术";
  decisions.relationships[0].unresolvedKeyIssues = [issue];
  decisions.relationships[0].yCombinationAnalysis = { status: "UNRESOLVED", reason: "说明书未获取，无法判断具体技术启示" };
  await runClassificationFixture(facts, classificationReferences(), [facts, decisions, confirmedClassifications, decisions, { verdicts: [{ documentId: "D1", answer: "yes" }] }], (results, prompts) => {
    assert.equal(prompts.length, 7);
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[1].category, "A");
    assert.deepEqual(results[0].classificationReasoning.unresolvedKeyIssues, [issue]);
    assert.ok(results[0].ruleValidation.errors.includes(`关键未决问题：${issue}`));
    assert.doesNotMatch(results[0].conclusion.split("程序未自动确认")[0], /缺乏结合启示/);
  });
});

test("理由纠正调用失败时保留原始未决项，不伪造确认或无限重试", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const decisions = classificationDecisions("A", "A");
  decisions.relationships[0].unresolvedKeyIssues = ["结合启示的技术含义尚不明确，需核实控制器兼容性"];
  await runClassificationFixture(facts, classificationReferences(), [facts, decisions, confirmedClassifications, new Error("纠正调用失败")], (results, prompts) => {
    assert.equal(prompts.length, 6);
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[1].category, "A");
    assert.deepEqual(results[0].classificationReasoning.unresolvedKeyIssues, decisions.relationships[0].unresolvedKeyIssues);
  });
});

test("说明书证据可计入覆盖，缺少权利要求不自动降为待复核", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const references = classificationReferences();
  references[0].claims = "";
  references[0].description = "说明书明确公开F1\n说明书明确公开F2";
  references[0].availableSections = ["description"];
  facts.documents[0].disclosures.forEach((item) => {
    item.sourceType = "description";
    item.evidenceText = `说明书明确公开${item.featureId}`;
  });
  await runClassificationFixture(facts, references, [facts, classificationDecisions(), confirmedClassifications], (results, prompts) => {
    assert.equal(results[0].category, "X");
    assert.equal(results[0].metrics.coverageRate, 100);
    assert.equal(results[0].requiresHumanReview, false);
    assert.equal(results[0].confidence, "中");
    assert.match(prompts[3], /其他全文部分可作为证据/);
    assert.doesNotMatch(results[0].reviewNote, /不得用说明书/);
  });
});

test("原文排版空白不使有效证据失效，缺少附图说明不阻断分类", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  const references = classificationReferences();
  references[0].claims = "权利要求公开\n F1　权利要求公开 F2";
  references[0].description = "";
  references[0].availableSections = ["claims"];
  await runClassificationFixture(facts, references, [facts, classificationDecisions(), confirmedClassifications], (results) => {
    assert.equal(results[0].category, "X");
    assert.equal(results[0].metrics.coverageRate, 100);
    assert.equal(results[0].requiresHumanReview, false);
    assert.equal(results[0].evidenceChain.fullTextVerification, "材料不足");
  });
});

test("来源不符或编造的引用修复失败时，不缓存也不把该篇交给B/C确认", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  facts.documents[0].disclosures[0].evidenceText = "原文并不存在的记载";
  facts.documents[0].disclosures[1].sourceType = "drawings";
  facts.combinations[0].motivationEvidence[0].evidenceText = "虚构的结合启示";
  await runClassificationFixture(facts, classificationReferences(), [facts, classificationDecisions("A"), confirmedClassifications], (results, prompts) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[0].evidenceChain, undefined);
    assert.match(results[0].reviewNote, /结构不完整/);
    assert.ok(prompts.filter(prompt => prompt.includes("智能体 B")).every(prompt => prompt.includes('输入文献 ID：["D2"]')));
  });
});

test("C 单篇格式错误仅重试该篇，不拖累已经确认的文献", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions(),
    { verdicts: [{ documentId: "D1", answer: "yes" }, { documentId: "D2", answer: "maybe" }] },
    { verdicts: [{ documentId: "D2", answer: "yes" }] },
  ], (results, prompts) => {
    assert.deepEqual(results.map((item) => item.category), ["X", "A"]);
    assert.equal(prompts.length, 6);
    assert.match(prompts[5], /输入文献 ID：\["D2"\]/);
  });
});

test("批量复核重试仍遗漏文献时逐篇补充复核并保留已确认结果", async () => {
  const facts = evidenceFixture(["F1", "F2"]);
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions(),
    { verdicts: [{ documentId: "D1", answer: "yes" }] },
    { verdicts: [] },
    { verdicts: [{ documentId: "D2", answer: "yes" }] },
  ], (results, prompts) => {
    assert.deepEqual(results.map(item => item.category), ["X", "A"]);
    assert.equal(prompts.length, 7);
    assert.match(prompts[6], /输入文献 ID：\["D2"\]/);
  });
});

test("B/C 有分歧时自动重判一次，可纠正过严的人工复核结论", async () => {
  const facts = evidenceFixture();
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions("REVIEW_REQUIRED"), confirmedClassifications,
    classificationDecisions("A"), confirmedClassifications,
  ], (results, prompts) => {
    assert.equal(results[0].category, "A");
    assert.equal(results[0].requiresHumanReview, false);
    assert.equal(results[0].decisionAudit.verifiedByThreeAgents, true);
    assert.equal(prompts.length, 7);
    assert.match(prompts[5], /自动纠正要求/);
  });
});

test("自动重判后仍被 C 否决时保留人工复核，不强行判为 A", async () => {
  const facts = evidenceFixture();
  const reason = "F1 的引文未说明控制关系。";
  const rejected = { verdicts: [{ documentId: "D1", answer: "no", reason }, { documentId: "D2", answer: "yes", reason: "有可回查的背景依据。" }] };
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions(), rejected, classificationDecisions(), rejected,
  ], (results, prompts) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[0].requiresHumanReview, true);
    assert.equal(results[1].category, "A");
    assert.equal(results[0].decisionAudit.verificationReason, reason);
    assert.equal(results[1].decisionAudit.verificationReason, "有可回查的背景依据。");
    assert.equal(prompts.length, 7);
    assert.ok(prompts[5].includes(reason));
  });
});

test("C 调用失败自动重试复核，不将模型故障描述为否定结论", async () => {
  const facts = evidenceFixture();
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions("A"), new Error("模型连接失败"), new Error("模型连接失败"),
  ], (results, prompts) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.match(results[0].reviewNote, /未返回有效复核结果/);
    assert.doesNotMatch(results[0].reviewNote, /复核为 no/);
    assert.equal(prompts.length, 7);
    assert.match(prompts[5], /输入文献 ID：\["D1"\]/);
    assert.match(prompts[6], /输入文献 ID：\["D2"\]/);
  });
});

test("争议项重判后复核调用失败，不撤销其他独立文献的确认结果", async () => {
  const facts = evidenceFixture();
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions(),
    { verdicts: [{ documentId: "D1", answer: "no" }, { documentId: "D2", answer: "yes" }] },
    classificationDecisions("A"), new Error("模型连接失败"),
  ], (results) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[1].category, "A");
    assert.equal(results[1].decisionAudit.verifiedByThreeAgents, true);
  });
});

test("重判遗漏争议文献时不影响已确认的独立文献", async () => {
  const facts = evidenceFixture();
  await runClassificationFixture(facts, classificationReferences(), [
    facts, classificationDecisions(),
    { verdicts: [{ documentId: "D1", answer: "no" }, { documentId: "D2", answer: "yes" }] },
    { relationships: [classificationDecisions().relationships[1]] },
    { verdicts: [{ documentId: "D1", answer: "no" }] },
  ], (results) => {
    assert.equal(results[0].category, "REVIEW_REQUIRED");
    assert.equal(results[1].category, "A");
    assert.equal(results[1].decisionAudit.verifiedByThreeAgents, true);
  });
});

test("组合成员重判后，依赖该成员的旧 Y 结论必须重新复核", async () => {
  const facts = evidenceFixture();
  const initial = { relationships: ["D1", "D2"].map((documentId) => ({
    documentId, relation: "Y", combinationDocumentIds: ["D1", "D2"], reason: "互补组合",
  })) };
  const revised = classificationDecisions("A", "Y");
  revised.relationships[1].combinationDocumentIds = ["D1", "D2"];
  await runClassificationFixture(facts, classificationReferences(), [
    facts, initial,
    { verdicts: [{ documentId: "D1", answer: "no" }, { documentId: "D2", answer: "yes" }] },
    revised,
    { verdicts: [{ documentId: "D1", answer: "yes" }, { documentId: "D2", answer: "no" }] },
  ], (results, prompts) => {
    assert.equal(results[0].category, "A");
    assert.equal(results[1].category, "REVIEW_REQUIRED");
    assert.match(prompts[6], /输入文献 ID：\["D1","D2"\]/);
  });
});

test("互补组合覆盖100且启示High判Y，Y优先于IO=false的A规则", () => {
  const results = classifyEvidence(
    evidenceFixture(),
    ["D1", "D2"],
    sourceMap(),
  );
  assert.deepEqual(
    results.map((item) => item.category),
    ["Y", "Y"],
  );
  assert.equal(results[0].metrics.innovationOverlap, false);
  assert.equal(results[0].metrics.coverageRate, 50);
  assert.equal(results[0].metrics.combinedCoverageRate, 100);
});

test("D1与两篇补充文件各自提供独立特征时可形成三篇Y组合", () => {
  const input = {
    features: [
      { id: "F1", text: "特征1", isInnovation: true, importance: "CORE" },
      { id: "F2", text: "特征2", isInnovation: true, importance: "CORE" },
      { id: "F3", text: "特征3", isInnovation: true, importance: "CORE" },
    ],
    documents: ["D1", "D2", "D3"].map((id, index) => ({
      id,
      confidence: "中",
      materiallyRelevant: true,
      sameCoherentSolution: true,
      relationshipsPreserved: true,
      sequencePreserved: true,
      parameterLimitsPreserved: true,
      reviewNote: "测试",
      disclosures: [
        {
          featureId: `F${index + 1}`,
          disclosureStatus: "EXPLICIT",
          sourceType: "claims",
          evidenceText: `权利要求公开F${index + 1}`,
        },
      ],
    })),
    combinations: [
      {
        documentIds: ["D1", "D2", "D3"],
        motivationScore: "High",
        motivationReason: "针对同一技术问题分别提供互补手段",
        motivationType: "SAME_TECHNICAL_PROBLEM",
        motivationEvidence: [
          {
            documentId: "D1",
            sourceType: "description",
            evidenceText: "同一技术问题",
          },
        ],
        technicallyCompatible: true,
        teachingAway: false,
        hindsightDetected: false,
      },
    ],
  };
  const sources = new Map(
    ["D1", "D2", "D3"].map((id, index) => [
      id,
      {
        claims: `权利要求公开F${index + 1}`,
        description: "同一技术问题",
        drawings: "",
      },
    ]),
  );
  const results = classifyEvidence(input, ["D1", "D2", "D3"], sources);
  assert.deepEqual(
    results.map((item) => item.category),
    ["Y", "Y", "Y"],
  );
  assert.equal(results[0].metrics.combinationDocumentIds.length, 3);
});

test("组合启示Low、覆盖未满或单篇零覆盖均判A", () => {
  for (const input of [
    evidenceFixture(["F1"], ["F2"], "Low"),
    evidenceFixture(["F1"], ["F1"]),
    evidenceFixture([], ["F1", "F2"]),
  ]) {
    assert.notEqual(
      classifyEvidence(input, ["D1", "D2"], sourceMap())[0].category,
      "Y",
    );
  }
});

test("部分披露、空证据不计入覆盖；无效组合文献会被忽略", () => {
  const input = evidenceFixture();
  input.documents[0].disclosures[0].disclosureStatus = "PARTIAL";
  assert.equal(
    classifyEvidence(input, ["D1", "D2"], sourceMap())[0].metrics.coverageRate,
    0,
  );
  input.documents[0].disclosures[0].disclosureStatus = "EXPLICIT";
  input.documents[0].disclosures[0].evidenceText = "不存在的原文";
  assert.equal(
    classifyEvidence(input, ["D1", "D2"], sourceMap())[0].metrics.coverageRate,
    0,
  );
  input.combinations[0].documentIds = ["D1", "fake"];
  assert.doesNotThrow(() =>
    classifyEvidence(input, ["D1", "D2"], sourceMap()),
  );
  input.combinations[0].documentIds = ["D1", "D1"];
  assert.doesNotThrow(() =>
    classifyEvidence(input, ["D1", "D2"], sourceMap()),
  );
});

test("模型重复或漏写特征和文献ID时按无披露证据补齐", () => {
  const input = evidenceFixture();
  input.features.push({ id: "F1", text: "重复特征", isInnovation: true });
  input.documents[1].id = "D1";
  const results = classifyEvidence(input, ["D1", "D2"], sourceMap());
  assert.equal(results.length, 2);
  assert.equal(results[1].category, "EXCLUDE");
});

test("X必须是同一完整方案；无动机证据不判Y", () => {
  const input = evidenceFixture(["F1", "F2"]);
  input.documents[0].sameCoherentSolution = false;
  assert.equal(
    classifyEvidence(input, ["D1", "D2"], sourceMap())[0].category,
    "REVIEW_REQUIRED",
  );
  const partial = evidenceFixture();
  partial.combinations = [];
  assert.notEqual(
    classifyEvidence(partial, ["D1", "D2"], sourceMap())[0].category,
    "Y",
  );
});

test("无可回查的证据或仅同领域组合不能自动判X/Y", () => {
  const input = evidenceFixture(["F1", "F2"]);
  input.documents[0].disclosures[1].evidenceText = "虚构证据";
  const [result] = classifyEvidence(input, ["D1", "D2"], sourceMap());
  assert.equal(result.category, "REVIEW_REQUIRED");
  assert.match(result.riskFlags.join(","), /EVIDENCE_TEXT_NOT_VERIFIED/);
  const combination = evidenceFixture();
  combination.combinations[0].motivationType = "SAME_FIELD_ONLY";
  assert.notEqual(
    classifyEvidence(combination, ["D1", "D2"], sourceMap())[0].category,
    "Y",
  );
});

test("模型遗漏 isInnovation 时按非创新点处理，不阻断分类保存", () => {
  const input = evidenceFixture(["F1", "F2"]);
  delete input.features[0].isInnovation;
  const [result] = classifyEvidence(input, ["D1", "D2"], sourceMap());
  assert.equal(result.category, "X");
  assert.equal(result.metrics.innovationOverlap, true);
});

test("模型把单篇文献误写为组合时忽略该组合，不阻断分类保存", () => {
  const input = evidenceFixture(["F1"], ["F2"]);
  input.combinations = [
    {
      documentIds: ["D1"],
      motivationScore: "High",
      motivationReason: "错误的单篇组合",
    },
  ];
  const [result] = classifyEvidence(input, ["D1", "D2"], sourceMap());
  assert.notEqual(result.category, "Y");
});

test("模型输出未约定的结合等级或动机类型时保守归一化", () => {
  const input = evidenceFixture();
  input.combinations[0].motivationScore = "Medium";
  input.combinations[0].motivationType = "SUPPLEMENTARY_IMPROVEMENT";
  const results = classifyEvidence(input, ["D1", "D2"], sourceMap());
  assert.deepEqual(
    results.map((item) => item.metrics.motivationScore),
    ["Low", "Low"],
  );
  assert.notEqual(results[0].category, "Y");
});

test("完整单篇X存在时，不把同一文件再放入Y组合", () => {
  const results = classifyEvidence(
    evidenceFixture(["F1", "F2"], ["F1"]),
    ["D1", "D2"],
    sourceMap(),
  );
  assert.equal(results[0].category, "X");
  assert.notEqual(results[1].category, "Y");
});

test("检索计划保留主题、核心特征、关系和语义检索通道", () => {
  const plan = buildRetrievalPlan(
    {
      inventionName: "电池热管理方法",
      technicalField: "新能源汽车",
      backgroundTechnology: "现有冷却响应慢",
      technicalProblem: "局部温差过大",
      technicalSolution: "检测单体温差并控制局部冷却",
      beneficialEffects: "提高温度一致性",
      keyTechnicalFeatures: ["温差检测", "局部冷却控制"],
      searchKeywords: ["电池热管理", "温差检测", "局部冷却"],
      ipcSuggestions: [{ code: "B60L", name: "电动车辆" }],
      sourceTextLength: 100,
    },
    {
      topic: "电池热管理方法",
      keywords: ["电池热管理", "温差检测", "局部冷却"],
      ipcCodes: ["B60L"],
      sortBy: "relevance",
      limit: 20,
      explanation: "测试",
    },
  );
  assert.ok(plan.routes.some((route) => route.purpose === "TOPIC"));
  assert.ok(plan.routes.some((route) => route.purpose === "CORE_FEATURE"));
  assert.ok(
    plan.routes.some(
      (route) => route.purpose === "TECHNICAL_RELATION" && route.keywordMatch === "all",
    ),
  );
  const semantic = plan.routes.find((route) => route.purpose === "SEMANTIC");
  assert.ok(semantic?.semanticQuery.includes("检测单体温差"));
});

test("专利检索会规范化 IPC 空格和版本号", () => {
  assert.deepEqual(
    normalizeIpcCodes([
      "G06N 3/08",
      "G06N    3/08    (2023.01)",
      "G06V 10/764",
    ]),
    ["G06N3/08", "G06V10/764"],
  );
});

test("全文字段只使用数据库实际存在的白名单列", () => {
  assert.deepEqual(
    resolvePatentTextColumns(["id", "claims", "description", "drawings"]),
    { claims: "claims", description: "description", drawings: "drawings" },
  );
  assert.deepEqual(
    resolvePatentTextColumns(["id", "claim_text"], { claims: "unknown" }),
    { claims: "claim_text" },
  );
});


const {
  parsePatentModelResponse,
  PatentModelResponseError,
  patentAnalysisSummarySchema,
  analyzePatentContent,
  summarizePatentAnalyses,
} = require("../../src/modules/patents/server/services/parse/service.ts");

const validPatentResult = {
  inventionName: "冷却装置", applicationType: "无法判断",
  technicalField: "电池热管理", technicalProblem: "温差较大",
  technicalSolution: "检测温度并调节泵速", technicalEffect: "减小温差",
  technicalOverview: "根据温度调节泵速以减小温差。",
};
const patentInput = {
  bibliographicData: "", title: "", abstract: "", description: "电池冷却材料",
  claims: "", drawings: "",
};
const patentAnalyses = [
  { fileName: "a.pdf", result: validPatentResult },
  { fileName: "b.pdf", result: validPatentResult },
];
const patentSources = [
  { ...patentInput, claims: "检测电池温度并调节冷却水泵转速。" },
  { ...patentInput, claims: "根据电池的温度信号控制水泵转速。" },
];
const validDraft = {
  overview: "两份材料涉及电池冷却", problems: [], effects: [], differences: [],
  solutions: [{
    conclusion: "专利1和2均根据电池温度调节水泵转速",
    evidence: patentSources.map((source, i) => ({ patentIndex: i + 1, quote: source.claims })),
  }],
};
const validAudit = {
  decisions: [{ id: "solutions-0", supported: true, reason: "两份权利要求均有记载" }],
  overview: "两份材料均涉及水泵转速控制", differences: [],
};
const validPatentSummary = {
  overview: validAudit.overview, commonTechnicalProblems: [],
  commonTechnicalSolutions: [validDraft.solutions[0].conclusion], technicalEffects: [],
  differences: [], searchFocus: [],
};

function usePatentOutputMode(t, mode) {
  for (const key of ["AI_STRUCTURED_OUTPUT_MODE", "AI_VISION_STRUCTURED_OUTPUT_MODE"]) {
    const previous = process.env[key];
    process.env[key] = mode;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

async function withPatentMock(invoke, action) {
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  const oldKey = process.env.OPENAI_API_KEY;
  const oldError = console.error;
  const logs = [];
  process.env.OPENAI_API_KEY = "test-key";
  // 既有分类用例不接受局部修复建议；该阶段由专门的证据可靠性用例验证。
  ChatOpenAI.prototype.invoke = (...args) => String(args[0]).includes("你是证据局部修复员") ? Promise.resolve(patentResponse({ documents: [] })) : invoke(...args);
  console.error = (...args) => logs.push(args);
  try { await action(logs); }
  finally {
    ChatOpenAI.prototype.invoke = original;
    console.error = oldError;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  }
}
function patentResponse(value, finishReason = "stop") {
  return { content: JSON.stringify(value), response_metadata: { finish_reason: finishReason } };
}

test("专利 JSON 内容块无损拼接且忽略推理块", () => {
  const text = JSON.stringify(validPatentResult);
  const result = parsePatentModelResponse([
    { type: "reasoning", text: "推理不是最终答案" },
    { type: "text", text: text.slice(0, 30) },
    { type: "output_text", text: text.slice(30) },
  ]);
  assert.deepEqual(result, validPatentResult);
});

test("专利格式严格拒绝缺字段、错误类型、额外字段和非约定申请类型", () => {
  const missing = { ...validPatentResult };
  delete missing.technicalEffect;
  for (const value of [
    {}, missing, { ...validPatentResult, technicalSolution: ["检测温度"] },
    { ...validPatentResult, technicalField: null },
    { ...validPatentResult, inventionName: 123 },
    { ...validPatentResult, applicationType: "发明专利" },
    { ...validPatentResult, extra: "不能增加字段" },
    { data: validPatentResult }, [validPatentResult],
  ]) assert.throws(() => parsePatentModelResponse(JSON.stringify(value)), PatentModelResponseError);
  assert.deepEqual(parsePatentModelResponse(JSON.stringify({
    ...validPatentResult, technicalEffect: "",
  })), { ...validPatentResult, technicalEffect: "" });
});

test("专利格式严格拒绝空响应、截断 JSON、解释文字和代码围栏", () => {
  const text = JSON.stringify(validPatentResult);
  for (const value of [null, "", "null", text.slice(0, -1), "结果如下：" + text,
    "\x60\x60\x60json\n" + text + "\n\x60\x60\x60"]) {
    assert.throws(() => parsePatentModelResponse(value), PatentModelResponseError);
  }
});

test("专利解析保留选填字段，比较草稿与独立复核分别发送严格 Schema", async t => {
  usePatentOutputMode(t, "json_schema");
  let calls = 0;
  await withPatentMock(async (messages, options) => {
    calls += 1;
    const format = options.response_format;
    assert.equal(format.type, "json_schema");
    const schema = format.json_schema.schema;
    assert.equal(schema.additionalProperties, false);
    if (calls === 1) {
      assert.equal(format.json_schema.name, "patent_parse_result");
      assert.equal(format.json_schema.strict, false);
      assert.deepEqual([...schema.required].sort(), Object.keys(validPatentResult).sort());
      assert.ok(schema.properties.customFocus && schema.properties.customAnalysis);
      assert.deepEqual(schema.properties.applicationType.enum, ["发明", "实用新型", "外观设计", "无法判断"]);
      return patentResponse(validPatentResult);
    }
    assert.equal(format.json_schema.strict, true);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    assert.equal(schema.properties.differences.maxItems, 8);
    if (calls === 2) {
      assert.equal(format.json_schema.name, "patent_comparison_draft");
      for (const key of ["problems", "solutions", "effects"]) assert.equal(schema.properties[key].maxItems, 5);
      return patentResponse(validDraft);
    }
    assert.equal(format.json_schema.name, "patent_comparison_audit");
    assert.equal(schema.properties.decisions.maxItems, 15);
    assert.deepEqual(JSON.parse(messages.at(-1).content).candidates.map(point => point.id), ["solutions-0"]);
    return patentResponse(validAudit);
  }, async () => {
    assert.deepEqual(await analyzePatentContent(patentInput), validPatentResult);
    assert.deepEqual(await summarizePatentAnalyses(patentAnalyses, patentSources), validPatentSummary);
    assert.equal(calls, 3);
  });
});

test("模型首轮格式错误时按原始材料重新生成一次并校验", async t => {
  usePatentOutputMode(t, "json_object");
  let calls = 0;
  await withPatentMock(async (messages, options) => {
    calls += 1;
    assert.equal(options.response_format.type, "json_object");
    assert.ok(messages.some(message => /JSON Schema.*technicalOverview/.test(message.content)));
    if (calls === 1) return patentResponse({ inventionName: "不能补空字段" });
    assert.ok(messages.some(message => /上次输出未通过格式校验/.test(message.content)));
    assert.ok(messages.some((message) => JSON.stringify(message.content).includes("电池冷却材料")));
    return patentResponse(validPatentResult);
  }, async () => {
    assert.deepEqual(await analyzePatentContent(patentInput), validPatentResult);
    assert.equal(calls, 2);
  });
});

test("模型连续不合规时停止重试并拒绝成功结果，日志不包含原文", async () => {
  let calls = 0;
  const privateText = "私有专利原文禁止写入日志";
  await withPatentMock(async () => {
    calls += 1;
    return { content: privateText, response_metadata: { finish_reason: "stop" } };
  }, async (logs) => {
    await assert.rejects(analyzePatentContent(patentInput), PatentModelResponseError);
    assert.equal(calls, 2);
    assert.equal(logs.length, 2);
    assert.ok(!JSON.stringify(logs).includes(privateText));
  });
});

test("模型标记截断或内容过滤时即使 JSON 合法也不得通过", async () => {
  for (const reason of ["length", "content_filter"]) {
    let calls = 0;
    await withPatentMock(async () => { calls += 1; return patentResponse(validPatentResult, reason); }, async () => {
      await assert.rejects(analyzePatentContent(patentInput), PatentModelResponseError);
      assert.equal(calls, 2);
    });
  }
});

test("多份汇总拒绝超限数组、错误元素、缺字段和额外字段", async () => {
  assert.equal(patentAnalysisSummarySchema.safeParse(validPatentSummary).success, true);
  for (const bad of [
    { ...validPatentSummary, commonTechnicalProblems: Array(9).fill("问题") },
    { ...validPatentSummary, searchFocus: Array(13).fill("关键词") },
  ]) assert.equal(patentAnalysisSummarySchema.safeParse(bad).success, false);
  const missing = { ...validDraft };
  delete missing.overview;
  for (const bad of [
    { ...validDraft, solutions: Array(6).fill(validDraft.solutions[0]) },
    { ...validDraft, effects: [123] },
    { ...validDraft, differences: "不是数组" },
    { ...validDraft, extra: "额外字段" }, missing,
  ]) {
    let calls = 0;
    await withPatentMock(async () => { calls += 1; return patentResponse(bad); }, async () => {
      await assert.rejects(summarizePatentAnalyses(patentAnalyses, patentSources), PatentModelResponseError);
      assert.equal(calls, 2);
    });
  }
});

test("汇总错误可重新生成一次恢复，服务商错误不会触发格式重试", async () => {
  let calls = 0;
  const responses = [{}, validDraft, validAudit];
  await withPatentMock(async () => {
    return patentResponse(responses[calls++]);
  }, async () => {
    assert.deepEqual(await summarizePatentAnalyses(patentAnalyses, patentSources), validPatentSummary);
    assert.equal(calls, 3);
  });
  calls = 0;
  const upstreamError = Object.assign(new Error("schema unsupported"), { status: 400 });
  await withPatentMock(async () => { calls += 1; throw upstreamError; }, async () => {
    await assert.rejects(analyzePatentContent(patentInput), (error) => error === upstreamError);
    assert.equal(calls, 1);
  });
});


test("专利检索在同一连接上串行查询列表与总数，异常时释放连接", async () => {
  const { Pool } = require("pg");
  const { searchPatents } = require("../../src/modules/patent-search/server/services/patent-search/service.ts");
  const original = Pool.prototype.connect;
  let active = false;
  let calls = 0;
  let releases = 0;
  let failure = null;
  const parameters = [];
  Pool.prototype.connect = async () => ({
    async query(sql, params) {
      assert.equal(active, false, "上一条查询未完成时不能发起下一条");
      active = true;
      calls += 1;
      parameters.push(params);
      try {
        await Promise.resolve();
        if (failure) throw failure;
        return sql.includes("COUNT(*)") ? { rows: [{ n: 1 }] } : {
          rows: [{ id: "p1", doc_number: "CN123", title: "电池冷却", ipc_codes: "B60L", applicants: "测试申请人" }],
        };
      } finally { active = false; }
    },
    release() { assert.equal(active, false); releases += 1; },
  });
  try {
    const result = await searchPatents({ keywords: ["电池"], limit: 10, offset: 0 });
    assert.equal(result.total, 1);
    assert.equal(result.items[0].docNumber, "CN123");
    assert.equal(calls, 2);
    assert.equal(releases, 1);
    assert.deepEqual(parameters[1], parameters[0].slice(0, -2));
    failure = new Error("数据库查询失败");
    calls = 0;
    await assert.rejects(searchPatents({ keywords: ["电池"] }), (error) => error === failure);
    assert.equal(calls, 1);
    assert.equal(releases, 2);
  } finally { Pool.prototype.connect = original; }
});
