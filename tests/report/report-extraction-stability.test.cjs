require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { applyFeatureRepair, featureRepairEnvelope } = require("../../src/modules/report/server/services/disclosure-feature-extraction/feature-repair.ts");
const { orderFeatureExtraction } = require("../../src/modules/report/server/services/disclosure-feature-extraction/extraction-stability.ts");

const blocks = [
  { id: "S1", text: "利用开关状态映射、SVPWM两次采样和三相电流零和约束重构三相电流。", locator: "段落1" },
  { id: "S2", text: "采用递推最小二乘法在线辨识定子电感与转子磁链。", locator: "段落2" },
];
const refs = i => [{ sourceId: blocks[i].id, quote: blocks[i].text }];
const units = ["基于SVPWM采样和零和约束的相电流重构机制", "基于递推最小二乘法的电机参数在线辨识机制"].map((text, i) => ({ text, references: refs(i), uncertainties: [] }));
const roots = () => units.map((unit, i) => ({ text: unit.text, hierarchyLevel: "L1", unitIds: [`U${i + 1}`], references: refs(i), parameters: [], technicalDetails: {} }));
const material = { inventionName: "电机电流重构与参数辨识", technicalField: "电机控制", technicalSolution: blocks.map(b => b.text).join("\n"), protectionPoints: "", technicalProblem: "", backgroundTechnology: "", beneficialEffects: "", sourceBlocks: blocks, keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 100 };
const emptyPatch = () => ({ updates: [], additions: [], removals: [], addedRelations: [] });

test("不同权利要求方案的特征分别归组，不汇成单一必需方案", async () => {
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units });
    assert.match(prompt, /不能把彼此独立的权利要求或互斥实施例中的特征汇成一个同时必需的方案/);
    return schema.parse({ features: roots().map((item, index) => ({ ...item, groups: [`G${index + 1}`] })),
      groups: [{ id: "G1", description: "第一完整方案" }, { id: "G2", description: "第二完整方案" }], relations: [], alternatives: [] });
  });
  assert.equal(result.targetStructure.schemeGroups.length, 2);
  assert.deepEqual(result.targetStructure.memberships.map(item => [item.schemeGroupId, item.featureId]), [["G1", "F1"], ["G2", "F2"]]);
});

test("两个独立并发提取即使模型颠倒单元和条目顺序，最终编号及关系端点仍一致", async () => {
  const counts = [0, 0];
  const plans = await Promise.all([false, true].map((reverse, window) => prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    counts[window]++;
    assert.match(prompt, /SVPWM两次采样/);
    assert.match(prompt, /同一机制/);
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units: reverse ? [...units].reverse() : units });
    const features = roots();
    return schema.parse({ features: reverse ? features.reverse() : features, relations: [{ from: reverse ? 1 : 2, to: reverse ? 2 : 1, description: "参数辨识结果供控制计算使用", references: refs(1) }] });
  })));
  assert.deepEqual(counts, [2, 2]); // 每个窗口各自运行模型，未复用另一窗口结果。
  assert.deepEqual(plans[0].features, plans[1].features);
  assert.deepEqual(plans[0].targetStructure, plans[1].targetStructure);
  assert.equal(plans[0].targetStructure.relations[0].fromId, "F2");
  assert.equal(plans[0].targetStructure.relations[0].toId, "F1");
});

test("遗漏单元只追加补丁，已有效特征的描述、参数、引用及技术关系保持不变", async () => {
  let calls = 0;
  const first = { ...roots()[0], parameters: [{ name: "采样次数", value: "2" }] };
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units });
    if (++calls === 1) return schema.parse({ features: [first] });
    assert.match(prompt, /其余条目已冻结/);
    assert.match(prompt, /只允许更新或删除以下原始特征序号：\[\]/);
    return schema.parse({ ...emptyPatch(), additions: [roots()[1]], addedRelations: [{ from: 2, to: 1, description: "辨识结果供控制计算使用", references: refs(1) }] });
  });
  assert.equal(calls, 2);
  assert.equal(result.features.length, 2);
  assert.equal(result.features[0].text, first.text);
  assert.deepEqual(result.targetStructure.features[0].parameters, first.parameters);
  assert.deepEqual(result.targetStructure.features[0].citations, first.references);
  assert.equal(result.targetStructure.relations[0].fromId, "F2");
  assert.deepEqual(result.targetStructure.technicalUnitReview.issues, []);
});

test("模型补丁越权重写有效项时拒绝整个补丁，保留已提取内容及未覆盖单元", async () => {
  let calls = 0;
  const result = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units });
    if (++calls === 1) return schema.parse({ features: [roots()[0]] });
    return schema.parse({ ...emptyPatch(), updates: [{ featureIndex: 1, feature: { ...roots()[0], text: "模型不应重写已经有效的技术机制" } }], additions: [roots()[1]] });
  });
  assert.equal(result.features[0].text, roots()[0].text);
  assert.ok(result.targetStructure.technicalUnitReview.units.some(unit => unit.id === "U2" && !unit.featureIds.length));
  assert.ok(result.warnings.some(w => w.includes("局部分层修正未完成")));
});

test("局部修复失败后的来源排序仍保留父级、关系与替代分支的真实指向", () => {
  const document = { features: [roots()[1], { text: "相电流重构的具体采样实现", hierarchyLevel: "L2", unitIds: ["U1"], parentIndex: 3, references: refs(0) }, roots()[0]], relations: [{ from: 3, to: 1, description: "数据使用关系" }], alternatives: [[2, 1]] };
  const sorted = orderFeatureExtraction(document, units.map((unit, i) => ({ ...unit, id: `U${i + 1}` })), blocks);
  assert.equal(sorted.features[0].text, roots()[0].text);
  assert.equal(sorted.features[1].parentIndex, 1);
  assert.equal(sorted.relations[0].from, 1);
  assert.equal(sorted.relations[0].to, 3);
  assert.deepEqual(sorted.alternatives, [[2, 3]]);
});

test("删除问题条目后重映射仍指向原特征，不能删除冻结子项的父级", () => {
  const original = { features: [roots()[0], { text: "重复的无效条目", unitIds: ["U1"] }, roots()[1]], relations: [{ from: 1, to: 3, description: "配合关系" }], alternatives: [[1, 3]], groups: [] };
  const result = applyFeatureRepair(original, { ...emptyPatch(), removals: [2] }, [2], ["U1"]);
  assert.equal(result.value.relations[0].to, 2);
  assert.deepEqual(result.value.alternatives, [[1, 2]]);
  assert.throws(() => applyFeatureRepair({ features: [roots()[0], { ...roots()[1], hierarchyLevel: "L2", parentIndex: 1 }] }, { ...emptyPatch(), removals: [1] }, [1], ["U1"]), /冻结子项/);
  assert.throws(() => applyFeatureRepair(original, { ...emptyPatch(), additions: [roots()[1]] }, [2], ["U1"]), /超出待修复/);
});

test("局部修复契约拒绝整批features替换与非法描述", () => {
  assert.equal(featureRepairEnvelope.safeParse({ ...emptyPatch(), features: roots() }).success, false);
  assert.equal(featureRepairEnvelope.safeParse({ ...emptyPatch(), updates: [{ featureIndex: 1, feature: { text: "" } }] }).success, false);
  const optional = featureRepairEnvelope.parse({ ...emptyPatch(), updates: [{ featureIndex: 1, feature: { text: "有效机制描述", parameters: [{}] } }] });
  assert.equal(optional.updates[0].feature.parameters, undefined);
});

test("问题二级提升为独立一级时清除旧父级，避免修复后仍错误挂接", () => {
  const original = { features: [roots()[0], { ...roots()[1], hierarchyLevel: "L2", parentIndex: 1 }] };
  const repaired = applyFeatureRepair(original, { ...emptyPatch(), updates: [{ featureIndex: 2, feature: roots()[1] }] }, [2], ["U2"]);
  assert.equal(repaired.value.features[1].hierarchyLevel, "L1");
  assert.equal(repaired.value.features[1].parentIndex, undefined);
});
