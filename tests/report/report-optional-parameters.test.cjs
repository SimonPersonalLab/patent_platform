require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { featureWarnings } = require("../../src/modules/report/domain/feature-warnings.ts");
const { normalizeFeatureParameters } = require("../../src/modules/report/server/services/disclosure-feature-extraction/feature-output.ts");

test("辅助参数逐项保留有效内容，数值格式可规范化，异常项和缺失字段不阻断", () => {
  assert.deepEqual(normalizeFeatureParameters([{ name: "采样次数", value: 2, unit: "次", operator: null }, {}, { name: "温度阈值", value: "35", unit: "℃", operator: ">" }]), [
    { name: "采样次数", value: "2", unit: "次", operator: undefined },
    { name: "温度阈值", value: "35", unit: "℃", operator: ">" },
  ]);
  for (const raw of [null, undefined, "温度35℃", {}, [{}]]) assert.equal(normalizeFeatureParameters(raw), undefined);
  assert.deepEqual(normalizeFeatureParameters([]), []);
});

test("无效或缺失parameters不重提、不告警，一级特征和完整原文限定仍保留", async () => {
  const quote = "当温度超过35℃且处于充电状态时，控制器启动水泵。";
  const refs = [{ sourceId: "S1", quote }];
  const material = { inventionName: "电池温控", technicalField: "电池", technicalSolution: quote, protectionPoints: "", technicalProblem: "", backgroundTechnology: "", beneficialEffects: "", sourceBlocks: [{ id: "S1", text: quote, locator: "段落1" }], keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: quote.length };
  for (const parameters of [undefined, null, "35℃", [{}]]) {
    let calls = 0;
    const plan = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
      calls++;
      if (prompt.startsWith("第一阶段：")) return schema.parse({ units: [{ text: "温度条件触发水泵控制", references: refs }] });
      assert.match(prompt, /parameters可记录正文之外的数值、范围和单位/);
      return schema.parse({ features: [{ text: "基于温度条件的充电水泵控制机制", hierarchyLevel: "L1", unitIds: ["U1"], references: refs, parameters }] });
    });
    assert.equal(calls, 2);
    assert.equal(plan.targetStructure.features[0].hierarchyLevel, "L1");
    assert.equal(plan.targetStructure.features[0].parameters, undefined);
    assert.equal(plan.targetStructure.features[0].citations[0].quote, quote);
    assert.deepEqual(plan.warnings, []);
  }
});

test("历史参数格式提示被隐藏，关键词失败及真实证据异常仍展示", () => {
  assert.deepEqual(featureWarnings(["第2项参数格式无效，需人工核对。", "第7项参数格式无效，需人工核对。", "F3：部分关键词不符合短名词、无数字或来源要求，已排除，请核对。", "F1：原文引用无法定位"]), [
    "F1：原文引用无法定位",
  ]);
});
