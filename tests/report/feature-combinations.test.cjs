require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { groupFeatureKeywords } = require("../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts");
const { buildReportKeywordFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { suggestFeatureCombinations } = require("../../src/modules/report/domain/feature-combinations.ts");

const or = (...keywords) => ({ keywords, operator: "OR" });
const formula = (text, words, proposed) =>
  buildReportKeywordFormula(words, [], groupFeatureKeywords(text, words, proposed));

test("配合工作的传感器不能被同一模型 OR 组或多次重叠分组改为替代关系", () => {
  const words = ["激光雷达", "IMU", "融合定位"];
  assert.equal(formula("激光雷达与IMU融合定位", words, [or(...words)]),
    '("激光雷达" AND "IMU" AND "融合定位")');
  const text = "移动机器人采用激光雷达（又称 LiDAR）和惯性测量单元（简称 IMU）进行融合定位。";
  const terms = ["移动机器人", "激光雷达", "LiDAR", "惯性测量单元", "IMU", "融合定位"];
  assert.equal(formula(text, terms, [or("激光雷达", "IMU")]),
    '("移动机器人" AND ("激光雷达" OR "LiDAR") AND ("惯性测量单元" OR "IMU") AND "融合定位")');
});

test("并列项按原文明示的末项关系合并，英文词项不能跨单词误配", () => {
  const words = ["摄像头", "激光雷达", "毫米波雷达", "目标检测"];
  assert.equal(formula("摄像头、激光雷达或毫米波雷达用于目标检测", words),
    '(("摄像头" OR "激光雷达" OR "毫米波雷达") AND "目标检测")');
  assert.equal(formula("摄像头、激光雷达及毫米波雷达用于目标检测", words, [or("摄像头", "毫米波雷达")]),
    '("摄像头" AND "激光雷达" AND "毫米波雷达" AND "目标检测")');
  assert.equal(formula("SIMU或摄像头，另配IMU", ["摄像头", "IMU"]), '("摄像头" AND "IMU")');
  assert.equal(formula("IMU OR GPS", ["IMU", "GPS"]), '(("IMU" OR "GPS"))');
});

function suggest({ count = 4, overrides, structure, schemeReview } = {}) {
  const features = Array.from({ length: count }, (_, i) => ({ id: "F" + (i + 1), hierarchyLevel: "L1" }));
  const routes = features.map(({ id }) => ({ id, featureId: id, purpose: "SEMANTIC" }));
  const options = routes.map(({ id }) => ({ id, label: id, formula: overrides?.[id] ?? '"' + id + '"' }));
  return suggestFeatureCombinations({ features, routes, targetStructure: { features, ...structure },
    schemeReview, queryScope: "L1" }, options).map(option => option.ids.join(""));
}

test("自动生成两项与三项交叉式，按关联优先并覆盖原顺序中的不同组合", () => {
  const linked = { fromId: "F2", toId: "F3", logic: "AND", sourceStatus: "LOCATED" };
  assert.deepEqual(suggest({ structure: { relations: [linked] } }), [
    "F2F3", "F1F2", "F3F4", "F1F2F3", "F2F3F4",
  ]);
  const choices = suggest({ count: 8, structure: { relations: [
    { ...linked, fromId: "F1", toId: "F5" }, { ...linked, fromId: "F5", toId: "F8", logic: "SEQUENCE" },
  ] } });
  assert.deepEqual(choices.slice(0, 2), ["F5F8", "F1F5"]);
  assert.equal(choices[3], "F1F5F8");
});

test("互斥特征不能被推荐共同检索，共用特征可分别与两个分支交叉", () => {
  for (const input of [
    { structure: { alternatives: [{ id: "A", featureIds: ["F1", "F2"] }] } },
    { structure: { relations: [{ fromId: "F1", toId: "F2", logic: "OR" }] } },
    { schemeReview: { targets: [{ id: "A", featureIds: ["F1", "F3"] }, { id: "B", featureIds: ["F2", "F3"] }] } },
    { structure: { memberships: [{ featureId: "F1", schemeGroupId: "A" }, { featureId: "F2", schemeGroupId: "B" }] } },
  ]) assert.deepEqual(suggest({ count: 3, ...input }), ["F2F3", "F1F3"]);
});

test("空条件、重复表达式和合并后超限的组合不进入推荐，其他组合仍然可用", () => {
  assert.deepEqual(suggest({ count: 2, overrides: { F1: "" } }), []);
  assert.deepEqual(suggest({ count: 2, overrides: { F1: '"F2"' } }), []);
  const part = '("' + "甲".repeat(1050) + '")';
  assert.deepEqual(suggest({ count: 3, overrides: { F1: part, F2: part.replace("甲", "乙") } }), ["F2F3", "F1F3"]);
});
