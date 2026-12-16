require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const { buildConclusionOpening, buildReportConclusionInput, buildConclusionClosing, formatConclusionBody } = require("../../src/modules/report/domain/conclusion.ts");

for (const [authorizationProspect, applicationType, expected] of [
  ["高", "发明", "具有较高创新性，建议申请发明专利"],
  ["中", "发明", "具有一定创新性，建议申请发明专利"],
  ["低", "实用新型", "创新性较低，建议申请实用新型专利"],
  ["无", "不申请专利", "未体现足够的创新性，不建议申请专利"],
  ["待复核", "待复核", "尚不能确定该方案的创新性，建议完成待复核事项后再确定申请类型"],
]) test(`结论开头：授权${authorizationProspect}，建议${applicationType}`, () => {
  const opening = buildConclusionOpening({ authorizationProspect, applicationType, usageProspect: "高", manualReviewRequired: authorizationProspect === "待复核" });
  assert.ok(opening.includes(expected));
});

test("用途前景不足不被误写成没有创新性", () => {
  const opening = buildConclusionOpening({ authorizationProspect: "高", usageProspect: "无", applicationType: "不申请专利", manualReviewRequired: false });
  assert.match(opening, /具有较高创新性/);
  assert.match(opening, /用途前景为无/);
  assert.match(opening, /不建议申请专利/);
  assert.doesNotMatch(opening, /无创新性|未体现足够/);
});

test("不同对比文件的分析分别成段，同一文件的连续说明不被拆散", () => {
  const body = "对比文件1公开了隔磁桥。对比文件1与本方案的区别是厚度关系。对比文件2（CN123456789A）中提到材料参数。对比文件2公开了另一种结构。\r\n\r\n另外，两文件均未记载限定比例。";
  assert.equal(formatConclusionBody(body), "对比文件1公开了隔磁桥。对比文件1与本方案的区别是厚度关系。\n\n对比文件2（CN123456789A）中提到材料参数。对比文件2公开了另一种结构。\n\n另外，两文件均未记载限定比例。");
  assert.equal(formatConclusionBody("对比文件1公开了结构。对比文件2尚待补充全文。"), "对比文件1公开了结构。\n\n对比文件2尚待补充全文。");
});

test("去除模型多余标题和收尾，结尾只重申已确定的结论", () => {
  assert.equal(formatConclusionBody("主要改进点及创造性评述：\n对比文件1公开了基础结构。综上，不建议申请专利。"), "对比文件1公开了基础结构。");
  assert.equal(buildConclusionClosing("根据本次检索结果，该方案具有较高创新性，建议申请发明专利。"), "综上，该方案具有较高创新性，建议申请发明专利。");
  assert.equal(buildConclusionClosing("根据现有材料，尚不能确定该方案的创新性，建议完成待复核事项后再确定申请类型。"), "综上，尚不能确定该方案的创新性，建议完成待复核事项后再确定申请类型。");
});

function fixture() {
  const patent = (id) => ({ id, title: `文献${id}`, docNumber: `CN12345678${id}A`, ipcCodes: ["H02K"] });
  return {
    disclosure: { inventionName: "技术方案", technicalSolution: "转子设置隔磁桥并限定厚度", protectionPoints: "隔磁桥厚度与永磁体尺寸的关系", keyTechnicalFeatures: ["隔磁桥"] },
    evaluation: { authorizationProspect: "中", usageProspect: "高", applicationType: "发明", ruleTrace: ["授权前景按相关文件确定"], inventionPointAssessments: [{ name: "隔磁结构", prospect: "中", reason: "相关 A 类文件达到五件" }] },
    classifications: [
      { patent: patent("1"), classification: { category: "A", conclusion: "相关结构", comparisonSummary: { similarities: "均设隔磁桥", differences: "未见厚度比例记载" }, featureMappings: [{ targetFeature: "厚度比例", assessment: "未披露", referenceDisclosure: "NOT_FOUND：未见记载" }] } },
      { patent: patent("2"), classification: { category: "REVIEW_REQUIRED", conclusion: "材料缺失尚不能确认", featureMappings: [] } },
      { patent: patent("3"), classification: { category: "EXCLUDE", conclusion: "不相关", featureMappings: [] } },
    ], searchResult: { total: 3 },
  };
}

test("结论输入包含实际方案、保护点、文献编号和证据，待复核文献不遗漏", () => {
  const params = buildReportConclusionInput(fixture());
  assert.equal(params.technicalSolution, "转子设置隔磁桥并限定厚度");
  assert.equal(params.protectionPoints, "隔磁桥厚度与永磁体尺寸的关系");
  const documents = params.keyPatentAnalysis.split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(documents.map((item) => item.reference), ["对比文件1", "对比文件2"]);
  assert.equal(documents[0].differences, "未见厚度比例记载");
  assert.equal(documents[0].featureEvidence[0].assessment, "未披露");
  assert.equal(documents[1].category, "待复核");
  assert.match(params.innovationAssessment, /隔磁结构：中/);
  assert.match(params.searchResults, /待复核 1 件/);
});

test("逐方案确认的类型及对比内容传到最终预览、授权统计、Word 和结论", async () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { applyTargetCategoryEdits } = require("../../src/modules/report/domain/manual-target-categories.ts");
  const { formatEvaluationSummary } = require("../../src/modules/report/domain/evaluation-summary.ts");
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const state = fixture();
  const [first, second] = state.classifications.map(row => row.classification);
  state.classifications = state.classifications.map(row => ({
    ...row, patent: { ...row.patent, applicant: "示例申请人" },
    classification: { category: "REVIEW_REQUIRED", featureMappings: [], conclusion: "汇总占位" },
  }));
  state.agentTargetClassifications = applyTargetCategoryEdits({
    method: "ABC", pendingParts: [], outputs: [
      { targetId: "T1", label: "共同技术部分", partial: false, results: [
        { documentId: "1", classification: { ...first, comparisonSummary: { similarities: "公开液冷底板", differences: "原类别的区别" } } },
        { documentId: "2", classification: { ...second, category: "A", comparisonSummary: { similarities: "用于电池冷却", differences: "采用独立液冷板" } } },
        { documentId: "3", classification: { category: "EXCLUDE", featureMappings: [] } },
      ] },
      { targetId: "T2", label: "辅助控制方案", partial: false, results: [
        { documentId: "1", classification: first },
      ] },
    ],
  }, [{ targetId: "T1", documentId: "1", category: "X" }]);
  const data = buildReportData(state);
  assert.deepEqual(data.searchResults.map(({ id, scopeLabel, category }) => [id, scopeLabel, category]), [
    ["1", "共同技术部分", "X"], ["2", "共同技术部分", "A"], ["1", "辅助控制方案", "A"],
  ]);
  assert.equal(data.searchResults[0].similarities, "公开液冷底板");
  assert.equal(data.searchResults[0].differences, "");
  assert.equal(data.searchResults[1].differences, "采用独立液冷板");
  assert.match(formatEvaluationSummary(data).authorizationLine, /X-1 件，Y-0 件/);
  const { ReportPreview } = require("../../src/modules/report/components/report-preview.tsx");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { createElement } = require("react");
  const preview = renderToStaticMarkup(createElement(ReportPreview, { data }));
  assert.match(preview, /引用文件（公开\/公告号及专利名称）/);
  assert.match(preview, /摘要信息<\/th>/);
  const xPreviewRow = preview.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g).find(row => row.includes("公开液冷底板"));
  assert.match(xPreviewRow, />X<.*相同点：公开液冷底板/);
  assert.match(xPreviewRow, /text-foreground[^>]*>.*相同点：公开液冷底板/);
  assert.doesNotMatch(xPreviewRow, /不同点/);
  assert.doesNotMatch(preview, /共同技术部分|辅助控制方案|CN123456783A|申请人|text-red/);

  const conclusionInput = buildReportConclusionInput(state);
  const comparisons = conclusionInput.keyPatentAnalysis.split("\n").map(line => JSON.parse(line));
  assert.deepEqual(comparisons.map(item => [item.scope, item.category]), [
    ["共同技术部分", "X"], ["共同技术部分", "A"], ["辅助控制方案", "A"],
  ]);
  assert.match(conclusionInput.searchResults, /保留 2 件，其中 X 类 1 件/);
  assert.equal(comparisons[0].differences, undefined);
  assert.doesNotMatch(conclusionInput.keyPatentAnalysis, /汇总占位|CN123456783A/);

  const xml = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  for (const expected of [">X</w:t>", ">摘要信息</w:t>", "相同点：公开液冷底板", "不同点：采用独立液冷板", 'w:color w:val="000000"'])
    assert.ok(xml.includes(expected), expected);
  assert.doesNotMatch(xml, /CN123456783A|汇总占位|共同技术部分|辅助控制方案|评价范围|申请人|w:color w:val="FF0000"/);
  const xWordRow = xml.match(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g).find(row => row.includes("公开液冷底板"));
  assert.doesNotMatch(xWordRow, /不同点/);
});

test("报告模板保留特殊字符，省略评估字段时仍可导出", async () => {
  const { POST } = require("../../app/api/report/template-export/route.ts");
  const AdmZip = require("adm-zip");
  const response = await POST(new Request("http://localhost/api/report/template-export", {
    method: "POST",
    body: JSON.stringify({ proposalName: "零件 $& 系列", generatedFormula: "TI=(焊接)" }),
  }));
  assert.equal(response.status, 200);
  const xml = new AdmZip(Buffer.from(await response.arrayBuffer())).readAsText("word/document.xml");
  assert.match(xml, /零件 \$&amp; 系列/);
});

test("检索式与模板导出接口拒绝无效 JSON 和无效字段", async () => {
  const handlers = [
    [require("../../app/api/report/search-formula-generation/route.ts").POST, { keywords: [null] }],
    [require("../../app/api/report/template-export/route.ts").POST, { proposalName: "零件", generatedFormula: "TI=(焊接)", ipcList: [null] }],
    [require("../../app/api/disclosure/template-export/route.ts").POST, { inventionName: 123, technicalField: "机械", techBackground: "背景", technicalSolution: "方案" }],
  ];
  for (const [post, invalidFields] of handlers) {
    for (const body of ["null", "{", JSON.stringify(invalidFields)]) {
      const response = await post(new Request("http://localhost", { method: "POST", body }));
      assert.equal(response.status, 400);
    }
  }
});

test("默认公知技术按交底书匹配并列作 A 类，兼容已确认的其他公知技术", async () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const state = fixture();
  state.disclosure.technicalSolution = "使用 VR 和增强现实引导检修。用 GPS 定位，采用 CAN 总线发送位置。使用 PWM 调节电机。";
  state.disclosure.keyTechnicalFeatures = ["使用二维码识别零部件", "未使用蓝牙。支持 ARGB 显示", "采用磁编码"];
  state.retrievalPlan = { targetStructure: { features: [], commonKnowledge: [
    { id: "K1", confirmed: true, title: "磁编码", text: "利用磁场变化记录和读取位置" },
    { id: "K2", confirmed: true, title: "真空镀膜", text: "真空镀膜用于金属表面处理" },
    { id: "K3", confirmed: false, title: "零部件", text: "未核对来源" },
  ] } };
  const data = buildReportData(state);
  const references = data.searchResults.filter(item => !item.publicationNumber);
  assert.deepEqual(references.map(item => item.title), ["磁编码", "VR AR", "卫星定位（GNSS）", "CAN 总线通信", "二维码识别", "脉宽调制（PWM）"]);
  assert.ok(references.every(item => item.category === "A" && item.differences === "" && item.similarities));
  const xml = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  const row = xml.match(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g).find(item => item.includes(">VR AR<"));
  assert.match(row, />A<.*>VR AR<.*相同点：使用 VR 和增强现实引导检修/s);
  assert.doesNotMatch(row, /公开号未提供|不同点|评价范围/);
});

test("逐方案排除结果不会以报告汇总中的待复核记录重新出现", () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const state = fixture();
  state.agentTargetClassifications = { method: "ABC", pendingParts: [], outputs: [
    { targetId: "T1", label: "共同技术部分", partial: false, results: state.classifications.map(({ patent }) => ({
      documentId: patent.id, classification: { category: "EXCLUDE", featureMappings: [] },
    })) },
  ] };
  assert.deepEqual(buildReportData(state).searchResults, []);
  assert.match(buildReportConclusionInput(state).searchResults, /保留 0 件/);
  state.agentTargetClassifications.outputs = [];
  assert.deepEqual(buildReportData(state).searchResults.map(item => item.category), ["A", "REVIEW_REQUIRED"]);
});

test("没有文献不生成虚构的对比文件，未有评估结果不擅自建议发明", () => {
  const data = fixture();
  data.classifications = [];
  data.evaluation = undefined;
  const params = buildReportConclusionInput(data);
  assert.match(params.keyPatentAnalysis, /不能据此宣称目标方案未被公开/);
  assert.doesNotMatch(params.conclusionOpening, /建议申请发明专利/);
});

test("流式结论固定先输出判断及申请建议，再输出改进点评述；兼容旧接口参数", async () => {
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY ||= "test-key";
  const { streamConclusion, conclusionGenerationChain } = require("../../src/modules/report/server/services/conclusion-generation/service.ts");
  if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
  const original = conclusionGenerationChain.stream;
  let captured;
  conclusionGenerationChain.stream = async (params) => {
    captured = params;
    return (async function* () { yield "对比文件1公开了隔磁桥，"; yield "本方案进一步限定厚度关系。对比文"; yield "件2公开了材料参数。\n综上，不建议申请专利。"; })();
  };
  try {
    const params = buildReportConclusionInput(fixture());
    let text = "";
    for await (const chunk of await streamConclusion(params)) text += chunk;
    assert.equal(text, `${params.conclusionOpening}\n\n主要改进点及创造性评述：\n\n对比文件1公开了隔磁桥，本方案进一步限定厚度关系。\n\n对比文件2公开了材料参数。\n\n综上，该方案具有一定创新性，建议申请发明专利。`);
    assert.equal((text.match(/综上/g) || []).length, 1);
    assert.equal(captured.technicalSolution, params.technicalSolution);
    const messages = await conclusionGenerationChain.first.formatMessages(captured);
    assert.match(messages.map((message) => message.content).join("\n"), /对 X 类应指出被单篇文件公开的特征/);
    let legacy = "";
    for await (const chunk of await streamConclusion({ searchTopic: "旧主题", searchResults: "结果", keyPatentAnalysis: "分析", patentMap: "", innovationAssessment: "" })) legacy += chunk;
    assert.equal(legacy, "对比文件1公开了隔磁桥，本方案进一步限定厚度关系。对比文件2公开了材料参数。\n综上，不建议申请专利。");
    assert.equal(captured.conclusionOpening, "");
  } finally { conclusionGenerationChain.stream = original; }
});

test("DOCX 导出保留分析段落和综上结尾的换行", async () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const state = fixture();
  const opening = buildConclusionOpening(state.evaluation);
  const text = `${opening}\n\n主要改进点及创造性评述：\n\n对比文件1公开了基础结构。\n\n对比文件2尚待补充材料。\n\n${buildConclusionClosing(opening)}`;
  const zip = new AdmZip(await generateReportDocumentFromTemplate(buildReportData(state, text)));
  const xml = zip.readAsText("word/document.xml");
  const paragraphs = xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g).map(p => p.replace(/<[^>]*>/g, ""));
  const label = paragraphs.indexOf("结论：");
  assert.notEqual(label, -1);
  assert.deepEqual(paragraphs.slice(label + 1, label + 6), text.split("\n\n"));
  assert.match(xml, /综上，该方案具有一定创新性，建议申请发明专利。/);
});

test("Word 和最终预览的对比与结论正文缩进两字、两端对齐、段间半行，标题编号及短字段不缩进", async () => {
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const { ReportPreview } = require("../../src/modules/report/components/report-preview.tsx");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { createElement } = require("react");
  const { DOMParser } = require("@xmldom/xmldom");
  const AdmZip = require("adm-zip");
  const state = fixture();
  state.generatedFormula = "TIAB=(转子 AND 隔磁桥)";
  const data = buildReportData(state, "依据现有资料。\r\n\r\n主要改进点及创造性评述：\n（1）厚度比例\n1.5 mm < d < 2 mm。");
  const xml = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  const errors = [];
  const doc = new DOMParser({ errorHandler: (_, error) => errors.push(error) }).parseFromString(xml, "text/xml");
  assert.deepEqual(errors, []);
  assert.doesNotMatch(xml, /CN123456783A|文献3/);
  const paragraphs = Array.from(doc.getElementsByTagName("w:p"));
  const property = (text, tag, name) => {
    const p = paragraphs.find(p => p.textContent === text);
    assert.ok(p, text);
    return p.getElementsByTagName(tag)[0]?.getAttribute(name);
  };
  for (const text of ["相同点：均设隔磁桥", "不同点：未见厚度比例记载", "依据现有资料。", "1.5 mm < d < 2 mm。"]) {
    assert.equal(property(text, "w:spacing", "w:afterLines"), "50");
    assert.equal(property(text, "w:ind", "w:firstLineChars"), "200");
    assert.equal(property(text, "w:jc", "w:val"), "both");
  }
  for (const text of ["结论：", "主要改进点及创造性评述：", "（1）厚度比例", "CN123456781A", "/文献1", "A", state.generatedFormula]) {
    assert.notEqual(property(text, "w:ind", "w:firstLineChars"), "200");
  }
  const preview = renderToStaticMarkup(createElement(ReportPreview, { data }));
  assert.match(preview, /space-y-\[0\.5lh\]/);
  assert.match(preview, /class="indent-\[2em\] text-justify">相同点：均设隔磁桥/);
  assert.match(preview, /class="indent-\[2em\] text-justify">依据现有资料。/);
  assert.match(preview, /class="text-left">（1）厚度比例/);
  assert.doesNotMatch(preview, /CN123456783A|文献3/);
});
