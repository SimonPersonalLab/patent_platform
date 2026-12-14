require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { targetStructureSchema } = require("../../src/modules/report/contracts/target-structure.ts");
const { prepareFeatureSearchPlan, confirmFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { requiresStructuredClassificationReview } = require("../../src/modules/report/domain/structure-classification-policy.ts");
const { describeStructuredClassificationReview, legacyStructureReviewReason } = require("../../src/modules/report/domain/structure-classification-policy.ts");
const { extractDisclosureFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");

test("分类拦截按实际触发条件说明，历史记录使用当前方案结构补充说明", () => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ReportClassificationValidation } = require("../../src/modules/report/components/report-classification-validation.tsx");
  const plan = {
    features: [{ id: "F1", text: "PID控制" }, { id: "F2", text: "阈值控制" }], routes: [],
    targetStructure: {
      features: [{ id: "F1", text: "PID控制", hierarchyLevel: "L1" }, { id: "F2", text: "阈值控制", hierarchyLevel: "L1" }],
      schemeGroups: [{ description: "流量控制" }, { description: "流道结构" }],
      alternatives: [{ featureIds: ["F1", "F2"] }],
    },
  };
  const [groupReason, alternativeReason] = describeStructuredClassificationReview(plan);
  assert.match(groupReason, /2 个候选技术构思.*流量控制.*流道结构/);
  assert.match(alternativeReason, /替代分支 1.*L1-01 PID控制.*L1-02 阈值控制/);
  assert.doesNotMatch(describeStructuredClassificationReview({ ...plan, targetStructure: { ...plan.targetStructure, schemeGroups: [] } }).join(), /候选技术构思/);
  assert.match(describeStructuredClassificationReview({ structureReviewRequired: true })[0], /旧报告/);
  const result = { category: "REVIEW_REQUIRED", riskFlags: ["CLASSIFICATION_INCOMPLETE"], conclusion: legacyStructureReviewReason };
  const html = renderToStaticMarkup(React.createElement(ReportClassificationValidation, { result, plan }));
  assert.match(html, /历史结果未保存具体触发项/);
  assert.match(html, /流量控制/);
  assert.match(html, /L1-01 PID控制/);
  const noPlan = renderToStaticMarkup(React.createElement(ReportClassificationValidation, { result }));
  assert.match(noPlan, /技术方案归属尚未确定/);
});

test("共享特征可归属多个构思，替代特征须分支评价", () => {
  const data = {
    sourceIds: ["P1"],
    features: ["F1", "F2", "F3"].map(id => ({ id, text: id, sourceIds: ["P1"], type: "CORE", attributionStatus: "ASSIGNED" })),
    schemeGroups: ["G1", "G2"].map(id => ({ id, description: id, sourceIds: ["P1"], reviewStatus: "PENDING" })),
    memberships: [{ featureId: "F1", schemeGroupId: "G1" }, { featureId: "F1", schemeGroupId: "G2" }, { featureId: "F2", schemeGroupId: "G1" }, { featureId: "F3", schemeGroupId: "G1" }].map(item => ({ ...item, role: "COMMON", sourceIds: ["P1"] })),
    relations: [], alternatives: [{ id: "ALT1", featureIds: ["F2", "F3"], sourceIds: ["P1"] }],
    targets: [{ id: "T1", kind: "DRAFT_TARGET", featureIds: ["F1", "F2"], relationIds: [], confirmationStatus: "UNCONFIRMED" }],
  };
  assert.equal(targetStructureSchema.safeParse(data).success, true);
  assert.equal(targetStructureSchema.safeParse({ ...data, targets: [{ ...data.targets[0], featureIds: ["F1", "F2", "F3"] }] }).success, false);
  assert.equal(targetStructureSchema.safeParse({ ...data, memberships: [...data.memberships, { ...data.memberships[0], sourceIds: ["虚构"] }] }).success, false);
});

function material(technicalSolution, sourceBlocks) {
  return {
    inventionName: "电池", technicalField: "电池", technicalSolution, sourceBlocks,
    protectionPoints: "", backgroundTechnology: "", technicalProblem: "", beneficialEffects: "",
    keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: technicalSolution.length,
  };
}

function featureModel(units, structure, keywords = {}) {
  return async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) return schema.parse({ units });
    if (prompt.startsWith("第二阶段：")) return schema.parse(structure);
    if (prompt.startsWith("核实技术方案的候选替代关系"))
      return schema.parse({ items: [{ id: "SCHEMES", status: "UNCERTAIN", reason: "需核对构思归属" }] });
    const [{ id }] = JSON.parse(prompt.split("数据：").at(-1));
    return schema.parse({ features: [{ id, keywords: keywords[id] }] });
  };
}

const coolingDisclosure = material("设置冷却板。设置传感器。", [
  { id: "DISC-1", text: "设置冷却板。", locator: "文本段落1" },
  { id: "DISC-2", text: "设置传感器。", locator: "文本段落2" },
]);

test("逐特征提取同时保存候选构思，并在特征改变时拒绝使用陈旧结构", async () => {
  const disclosure = material("多个冷却支路。控制器调节流量。");
  const plan = await prepareFeatureSearchPlan(disclosure, featureModel([
    { text: "多个冷却支路", references: ["E1"] }, { text: "控制器调节流量", references: ["E2"] },
  ], {
    features: [{ text: "多个冷却支路。", unitIds: ["U1"], groups: ["G1", "G2"] }, { text: "控制器调节流量。", unitIds: ["U2"], groups: ["G1"] }],
    groups: [{ id: "G1", description: "流量控制" }, { id: "G2", description: "支路结构" }],
    relations: [{ from: 2, to: 1, type: "CONTROL", references: ["E2"] }], alternatives: [],
  }, { F1: ["冷却支路"], F2: ["控制器"] }), async () => new Map());
  assert.deepEqual(plan.routes.map(route => route.keywords), [["冷却支路"], ["控制器"]]);
  assert.equal(plan.targetStructure.memberships.filter(item => item.featureId === "F1").length, 2);
  assert.equal(plan.targetStructure.relations[0].fromId, "F2");
  assert.equal(plan.targetStructure.targets.length, 0);
  assert.equal(requiresStructuredClassificationReview(plan), true);
  assert.equal(requiresStructuredClassificationReview({ structureReviewRequired: true }), true);
  assert.equal(requiresStructuredClassificationReview(undefined), false);
  const confirmed = confirmFeatureSearchPlan({ ...plan, targetStructure: { ...plan.targetStructure, features: plan.targetStructure.features.map(item => ({ ...item, reviewStatus: "CONFIRMED" })), targets: [{ id: "T1", kind: "DRAFT_TARGET", featureIds: ["F1", "F2"], relationIds: ["R1"], confirmationStatus: "CONFIRMED" }] } });
  assert.deepEqual(confirmed.targetStructure.targets[0].featureIds, ["F1", "F2"]);
  assert.throws(() => confirmFeatureSearchPlan({ ...plan, features: plan.features.map((f, i) => i ? f : { ...f, text: "已修改" }) }), /不一致/);
});

test("独立检查可补回有原文依据的遗漏，不接纳虚构内容", async () => {
  const generate = featureModel([{ text: "设置冷却板", references: ["E1"] }], {
    features: [{ text: "设置冷却板", unitIds: ["U1"] }],
  });
  const review = quote => extractDisclosureFeatures(coolingDisclosure, generate, async (_prompt, schema) =>
    schema.parse({
      updates: [], removals: [], addedRelations: [],
      newUnits: [{ text: "设置传感器", references: [{ sourceId: "DISC-2", quote }] }],
      additions: [{ text: "设置传感器", unitIds: ["QR1"] }],
    }));
  const verified = await review("设置传感器。");
  assert.equal(verified.qualityReviewCompleted, true);
  assert.deepEqual(verified.features.map(feature => feature.text), ["设置冷却板", "设置传感器"]);
  assert.deepEqual(verified.targetStructure.features[1].sourceIds, ["DISC-2"]);
  const rejected = await review("虚构的部件");
  assert.equal(rejected.qualityReviewCompleted, false);
  assert.deepEqual(rejected.features.map(feature => feature.text), ["设置冷却板"]);
});

test("归纳特征可引用多个真实原文片段，未确认不得创建评价方案", async () => {
  const plan = await prepareFeatureSearchPlan(coolingDisclosure, featureModel([
    { text: "设置冷却板和传感器", references: ["E1", "E2"] },
  ], {
    features: [{ text: "利用传感器辅助冷却板控制", unitIds: ["U1"], references: [
      { sourceId: "DISC-1", quote: "设置冷却板" }, { sourceId: "DISC-2", quote: "设置传感器" },
      { sourceId: "DISC-2", quote: "虚构引用" },
    ] }],
  }, { F1: ["传感器", "冷却板"] }), async () => new Map());
  const feature = plan.targetStructure.features[0];
  assert.equal(feature.text, "利用传感器辅助冷却板控制");
  assert.equal(feature.citations.length, 2);
  assert.deepEqual(feature.suggestedQuotes, ["虚构引用"]);
  assert.equal(feature.reviewStatus, "PENDING");
  const target = { id: "T1", kind: "DRAFT_TARGET", featureIds: ["F1"], relationIds: [], confirmationStatus: "CONFIRMED" };
  assert.equal(targetStructureSchema.safeParse({ ...plan.targetStructure, targets: [target] }).success, false);
  assert.equal(targetStructureSchema.safeParse({ ...plan.targetStructure, features: [{ ...feature, reviewStatus: "CONFIRMED" }], targets: [target] }).success, true);
  const altered = { ...plan, targetStructure: { ...plan.targetStructure, sourceBlocks: plan.targetStructure.sourceBlocks.map(block => block.id === "DISC-1" ? { ...block, text: "设置冷却板（被更改）。" } : block) } };
  assert.throws(() => confirmFeatureSearchPlan(altered, coolingDisclosure), /来源与原始解析结果不一致/);
});

test("一级特征保留算法、参数及关系独立依据，不把端点来源当关系证据", async () => {
  const text = "控制器接收温度信号。温度超过35℃时启动水泵。";
  const disclosure = material(text, [{ id: "P1", text, locator: "段落1" }]);
  const result = await extractDisclosureFeatures(disclosure, featureModel([
    { text: "控制器接收温度信号", references: ["E1"] }, { text: "温度超过35℃时启动水泵", references: ["E2"] },
  ], {
    features: [
      { text: "控制器接收温度信号", unitIds: ["U1"], featureKinds: ["ALGORITHM"], featureLevel: "SYSTEM" },
      { text: "温度超过35℃时启动水泵", unitIds: ["U2"], parameters: [{ name: "温度", value: "35", unit: "℃", operator: ">" }] },
    ],
    relations: [{ from: 1, to: 2, description: "温度超过阈值触发水泵", logic: "CONDITIONAL", references: [{ sourceId: "P1", quote: "温度超过35℃时启动水泵" }] }, { from: 2, to: 1, description: "自定义反馈关系", references: [{ sourceId: "P1", quote: "不存在的反馈" }] }],
  }));
  const structure = result.targetStructure;
  assert.deepEqual(structure.features.map(feature => feature.hierarchyLevel), ["L1", "L1"]);
  assert.equal(structure.features[1].parameters[0].value, "35");
  assert.deepEqual(structure.features[0].featureKinds, ["ALGORITHM"]);
  assert.equal(structure.relations[0].sourceStatus, "LOCATED");
  assert.equal(structure.relations[0].description, "温度超过阈值触发水泵");
  assert.equal(structure.relations[0].type, undefined);
  assert.equal(structure.relations[0].citations[0].quote, "温度超过35℃时启动水泵");
  assert.equal(structure.relations[1].sourceStatus, "UNLOCATED");
  assert.deepEqual(structure.relations[1].sourceIds, []);
  assert.deepEqual(structure.relations[1].suggestedQuotes, ["不存在的反馈"]);
  const [root, child] = structure.features;
  const legacy = { ...child, hierarchyLevel: "L2", parentFeatureId: root.id };
  assert.equal(targetStructureSchema.safeParse({ ...structure, features: [root, legacy] }).success, true);
  assert.equal(targetStructureSchema.safeParse({ ...structure, features: [{ ...root, parentFeatureId: child.id }, legacy] }).success, false);
});

test("重复特征合并后保留所有可回查原文，一级特征忽略循环父子引用", async () => {
  const text = "设置冷却板。控制水泵。";
  const disclosure = material(text, [{ id: "P1", text, locator: "段落1" }, { id: "P2", text: "另有设置冷却板。", locator: "段落2" }]);
  const result = await extractDisclosureFeatures(disclosure, featureModel([
    { text: "设置冷却板", references: ["E1"] }, { text: "控制水泵", references: ["E2"] },
    { text: "另一处设置冷却板", references: ["E3"] },
  ], {
    features: [
      { text: "设置冷却板", unitIds: ["U1"], parentIndex: 2 },
      { text: "控制水泵", unitIds: ["U2"], parentIndex: 1 },
      { text: "设置冷却板", unitIds: ["U3"] },
    ],
  }));
  assert.equal(result.targetStructure.features.length, 2);
  assert.deepEqual(result.targetStructure.features[0].sourceIds, ["P1", "P2"]);
  assert.deepEqual(result.targetStructure.features[0].unitIds, ["U1", "U3"]);
  assert.deepEqual(result.targetStructure.technicalUnitReview.units.map(unit => unit.featureIds), [["F1"], ["F2"], ["F1"]]);
  assert.ok(result.targetStructure.features.every(feature => feature.hierarchyLevel === "L1" && !feature.parentFeatureId));
  assert.equal(targetStructureSchema.safeParse(result.targetStructure).success, true);
});
