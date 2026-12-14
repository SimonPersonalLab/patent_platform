require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { generateFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { queryFeatures } = require("../../src/modules/report/domain/feature-query-scope.ts");
const { technicalSummaryIssues } = require("../../src/modules/report/server/services/disclosure-feature-extraction/summary-policy.ts");

const mechanisms = ["摄像头采集图像", "毫米波雷达采集距离轨迹", "震动传感器采集振动", "多源数据实时传输", "CNN提取图像特征", "RNN提取时序特征", "Transformer融合特征"];
const blocks = mechanisms.map((text, i) => ({ id: `S${i + 1}`, text, locator: `段落${i + 1}` }));
const disclosure = { inventionName: "多模态感知", technicalField: "感知", technicalProblem: "", beneficialEffects: "", backgroundTechnology: "", technicalSolution: mechanisms.join("；"), protectionPoints: "", sourceBlocks: blocks, ipcSuggestions: [], searchKeywords: [], keyTechnicalFeatures: [], sourceTextLength: 100 };
const references = i => [{ sourceId: blocks[i].id, quote: blocks[i].text }];
const inventory = { units: mechanisms.map((text, i) => ({ text, references: references(i), uncertainties: [] })) };
const hierarchy = () => ({ features: [
  { text: "多传感器分别感知与实时数据传输机制", hierarchyLevel: "L1", unitIds: ["U1", "U2", "U3", "U4"] },
  { text: "异构网络特征提取与融合机制", hierarchyLevel: "L1", unitIds: ["U5", "U6", "U7"] },
] });

test("技术总结检查识别参数复述，同时保留含数字的专业名称", () => {
  assert.ok(technicalSummaryIssues("摄像头以1080P分辨率、25fps帧率采集目标图像。").length);
  assert.ok(technicalSummaryIssues("毫米波雷达以0—10米探测距离、≤5°分辨率采集目标轨迹。").length);
  assert.ok(technicalSummaryIssues("智能识别技术").length);
  for (const text of ["基于毫米波雷达的目标距离与运动轨迹感知机制。", "基于3D视觉的车辆目标感知机制。", "基于5G的多源感知数据传输机制。", "基于ResNet50的目标图像特征提取机制。"]) assert.deepEqual(technicalSummaryIssues(text), []);
});

test("一级装配细节罗列触发概括检查，二级原文细节与机制概括不误报", () => {
  const descriptions = [
    "半隐藏把手采用基座、把手座与转动把手的三层装配结构：基座内凹安装槽固定把手座，把手转动设于把手窝内并构造拉手区域和底部拉手槽。",
    "把手由把手壳与把手面装配形成安装腔室，把手面上成型指示区域，安装腔室内设光传输组件，其出光面嵌合指示区域并与把手面形成平整表面。",
    "光源与出光面上下错位布置，光源向下出光并在导光件内形成倾斜导光路径，经折射均化后从出光面射出形成均匀光效。",
    "导光件采用出光条与导光部一体成型结构，出光条衔接于导光部下端，导光部内设光源腔室以容置光源。",
  ];
  for (const text of descriptions) {
    assert.ok(technicalSummaryIssues(text, "L1").some(issue => issue.includes("逐项复述")));
    assert.deepEqual(technicalSummaryIssues(text, "L2"), []);
  }
  for (const text of ["基于基座、把手座及把手三层装配与转动配合的半隐藏把手结构。", "基于把手内置光传输组件与齐平出光面的集成指示结构。", "通过光源错位布置与倾斜导光配合实现均匀出光。"])
    assert.deepEqual(technicalSummaryIssues(text, "L1"), []);
});

test("无核验结果时剔除已识别的实现过程复述，保留有效特征及原文", async () => {
  const original = "把手由把手壳与把手面装配形成安装腔室，把手面上成型指示区域，安装腔室内设光传输组件，其出光面嵌合指示区域并与把手面形成平整表面。";
  const valid = "控制器根据环境光强调节指示灯亮度。";
  const material = { ...disclosure, technicalSolution: original + valid, sourceBlocks: [
    { id: "S1", text: original, locator: "技术方案" }, { id: "S2", text: valid, locator: "技术方案" },
  ] };
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [
      { text: original, references: ["E1"] }, { text: valid, references: ["E2"] },
    ] });
    assert.match(prompt, /第二阶段/);
    return schema.parse({ features: [{ text: original, unitIds: ["U1"] }, { text: valid, unitIds: ["U2"] }] });
  });
  assert.deepEqual(result.features.map(feature => feature.text), [valid]);
  assert.deepEqual(result.routes.map(route => route.semanticQuery), [valid]);
  assert.deepEqual(result.targetStructure.technicalUnitReview.units.map(unit => unit.text), [valid]);
  assert.equal(result.targetStructure.features[0].citations[0].quote, valid);
  assert.ok(result.targetStructure.sourceBlocks.some(block => block.text === original));
  assert.deepEqual(result.warnings, []);
});

test("参数复述仅提示表达质量，保留原始描述及参数且不触发额外修正", async () => {
  let calls = 0;
  const material = { ...disclosure, technicalSolution: "摄像头以1080P分辨率、25fps帧率采集图像。", sourceBlocks: [] };
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [{ text: "摄像头图像采集", references: [{ sourceId: "PARSED-SOLUTION", quote: material.technicalSolution }] }] });
    if (++calls === 1) return schema.parse({ features: [{ text: "基于摄像头的目标视觉感知机制。", hierarchyLevel: "L1", unitIds: ["U1"], parameters: [{ name: "帧率", value: "25", unit: "fps" }] }] });
    assert.match(prompt, /摘要混入设备规格/);
    return schema.parse({ updates: [{ featureIndex: 2, feature: { text: "基于摄像头的目标图像采集机制。", hierarchyLevel: "L2", parentIndex: 1, unitIds: ["U1"] } }], additions: [], removals: [], addedRelations: [] });
  });
  assert.equal(calls, 1);
  const child = result.targetStructure.features[0];
  assert.equal(child.hierarchyLevel, "L1");
  assert.equal(child.parameters[0].value, "25");
});

test("缺少明确技术对象和任务的宽泛描述仍触发原有局部修复", async () => {
  let calls = 0;
  const text = "通过温度传感器采集水温。";
  const material = { ...disclosure, technicalSolution: text, sourceBlocks: [{ id: "S1", text, locator: "技术方案" }] };
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [{ text: "基于温度传感器的水温采集机制", references: [{ sourceId: "S1", quote: text }] }] });
    if (++calls === 1) return schema.parse({ features: [{ text: "数据采集", hierarchyLevel: "L1", unitIds: ["U1"] }] });
    assert.match(prompt, /描述过于宽泛/);
    return schema.parse({ updates: [{ featureIndex: 1, feature: { text: "基于温度传感器的水温采集", hierarchyLevel: "L1", unitIds: ["U1"] } }], additions: [], removals: [], addedRelations: [] });
  });
  assert.equal(calls, 2);
  assert.equal(result.targetStructure.features[0].text, "基于温度传感器的水温采集");
});

test("先识别独立单元，再构建传感采集与网络处理两组层级并核对覆盖", async () => {
  const stages = [];
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) { stages.push("units"); return schema.parse(inventory); }
    stages.push("hierarchy");
    assert.match(prompt, /第一阶段独立技术单元清单/);
    assert.ok(prompt.includes("U7"));
    return schema.parse(hierarchy());
  });
  assert.deepEqual(stages, ["units", "hierarchy"]);
  assert.equal(result.targetStructure.features.filter(item => item.hierarchyLevel === "L2").length, 0);
  assert.equal(result.targetStructure.features.length, 2);
  assert.ok(result.targetStructure.technicalUnitReview.units.every(unit => unit.featureIds.length === 1));
  assert.equal(result.targetStructure.technicalUnitReview.issues.length, 0);
});

test("DOCX表格坐标传给两个提取阶段，引用仍来自原文而不引用结构说明", async () => {
  const material = { ...disclosure, sourceBlocks: blocks.map((block, index) => ({ ...block, tableContext: { tableId: "DOCX表格1", row: index + 1, column: 2, rowSpan: 1, columnSpan: 1 } })) };
  let calls = 0;
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    calls++;
    assert.match(prompt, /tableCoordinates/); assert.match(prompt, /"tableId":"DOCX表格1"/); assert.match(prompt, /"column":2/);
    return schema.parse(prompt.startsWith("第一阶段：") ? inventory : hierarchy());
  });
  assert.equal(calls, 2);
  assert.ok(result.targetStructure.features.flatMap(f => f.citations).every(c => mechanisms.includes(c.quote)));
});

test("同任务多个单元无需二级，遗漏单元仅局部补充一级归属", async () => {
  let hierarchyCalls = 0;
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse(inventory);
    hierarchyCalls++;
    if (hierarchyCalls === 1) return schema.parse({ features: [hierarchy().features[0]] });
    assert.match(prompt, /U7/);
    const fixed = hierarchy();
    return schema.parse({ updates: [], additions: [fixed.features[1]], removals: [], addedRelations: [] });
  });
  assert.equal(hierarchyCalls, 2);
  assert.equal(result.targetStructure.technicalUnitReview.issues.length, 0);
});

test("分层修正失败保留有证据的遗漏单元，空一级不伪装为有效层级", async () => {
  let calls = 0;
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse(inventory);
    if (++calls > 1) throw new Error("修正服务不可用");
    return schema.parse({ features: [{ text: "多模态感知机制", hierarchyLevel: "L1" }] });
  });
  assert.equal(result.features.length, 1);
  assert.ok(result.targetStructure.features.every(feature => feature.hierarchyLevel === "UNKNOWN"));
  assert.ok(result.targetStructure.technicalUnitReview.units.every(unit => !unit.featureIds.length));
  assert.ok(result.targetStructure.technicalUnitReview.units.some(unit => unit.references.some(citation => citation.sourceId === "S7")));
});

test("全部独立一级特征有原文依据即可成立，无二级不修正、不降级、不重复补回单元", async () => {
  let calls = 0;
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    calls++;
    if (prompt.startsWith("第一阶段：")) return schema.parse(inventory);
    assert.match(prompt, /不生成二级特征/);
    assert.doesNotMatch(prompt, /每条L1必须有L2支撑/);
    return schema.parse({ features: mechanisms.map((text, i) => ({ text: `基于${text}的技术机制`, hierarchyLevel: "L1", unitIds: [`U${i + 1}`], references: references(i) })) });
  });
  assert.equal(calls, 2);
  assert.equal(result.features.length, mechanisms.length);
  assert.ok(result.targetStructure.features.every(f => f.hierarchyLevel === "L1" && f.sourceStatus === "LOCATED" && !f.parentFeatureId));
  assert.ok(result.targetStructure.technicalUnitReview.units.every(unit => unit.featureIds.length === 1));
  assert.deepEqual(result.targetStructure.technicalUnitReview.issues, []);
  assert.deepEqual(result.warnings, []);
});

test("有依据的无子项一级特征继续参与关键词生成，不会因层级待定被跳过", async () => {
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => schema.parse(prompt.startsWith("第一阶段：")
    ? { units: [inventory.units[0]] }
    : { features: [{ text: "基于摄像头的目标视觉感知机制", hierarchyLevel: "L1", unitIds: ["U1"], references: references(0) }] }));
  const generated = await generateFeatureSearchPlan(disclosure, result, async (_prompt, schema) => schema.parse({ features: [{ id: "F1", keywords: ["摄像头"], expansions: [] }] }), async () => new Map());
  assert.equal(generated.queryScope, "L1");
  assert.deepEqual(queryFeatures(generated).map(f => f.id), ["F1"]);
  assert.deepEqual(generated.routes[0].keywords, ["摄像头"]);
  assert.equal(generated.targetStructure.features[0].citations[0].quote, mechanisms[0]);
});

test("无子项一级特征的引用虚构时仍提示原文依据不足，不伪装为已定位", async () => {
  let calls = 0;
  const result = await prepareFeatureExtractionPlan(disclosure, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [inventory.units[0]] });
    if (++calls > 1) throw new Error("修正未能补足来源");
    return schema.parse({ features: [{ text: "基于视觉融合的场景识别机制", hierarchyLevel: "L1", unitIds: ["U1"], references: [{ sourceId: "S1", quote: "原文未披露的识别方法" }] }] });
  });
  const row = result.targetStructure.features[0];
  assert.equal(row.sourceStatus, "UNLOCATED");
  assert.equal(row.hierarchyLevel, "UNKNOWN");
  assert.ok(result.warnings.some(w => w.includes("一级特征缺少可回查原文依据")));
  assert.ok(result.warnings.every(w => !/缺少二级实现|缺少具体二级实现/.test(w)));
});
