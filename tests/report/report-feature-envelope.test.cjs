require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { toJsonSchema } = require("@langchain/core/utils/json_schema");
const { featureEnvelope, featureOutputFailureReason } = require("../../src/modules/report/server/services/disclosure-feature-extraction/feature-envelope.ts");

test("模型契约要求数组项含text，单个异常项不会让有效条目整批丢失", () => {
  const json = toJsonSchema(featureEnvelope);
  assert.equal(json.properties.features.items.type, "object");
  assert.equal(json.properties.features.items.properties.text.type, "string");
  assert.ok(json.properties.features.items.required.includes("text"));
  const parsed = featureEnvelope.parse({ features: [{ text: "有效的技术机制", parameters: null }, {}, null, { text: 123 }] });
  assert.equal(parsed.features[0].text, "有效的技术机制");
  assert.deepEqual(parsed.features.slice(1).map(item => item.text), ["", "", ""]);
});

test("兼容featureTier和明确父级ID，关系ID转换为项目序号且保留位置", () => {
  const parsed = featureEnvelope.parse({ features: [
    { id: "L1-01", featureTier: "L1", text: "一级技术机制", parentId: null, parentIndex: null },
    { id: "L2-01-01", featureTier: "L2", text: "二级具体实现", parentId: "L1-01", parentIndex: 0 },
  ], relations: [{ from: "L1-01", to: "L2-01-01", description: "数据输入" }], alternatives: [["L1-01", "L2-01-01"]] });
  assert.equal(parsed.features[0].hierarchyLevel, "L1");
  assert.equal(parsed.features[1].hierarchyLevel, "L2");
  assert.equal(parsed.features[1].parentIndex, 1);
  assert.equal(parsed.relations[0].to, 2);
  assert.deepEqual(parsed.alternatives, [[1, 2]]);
});

test("未知或重复父级ID不猜测归属，空输出仍拒绝且错误分类不泄露正文", () => {
  const parsed = featureEnvelope.parse({ features: [{ id: "DUP", text: "第一项" }, { id: "DUP", text: "第二项" }, { text: "具体实现", parentId: "DUP", parentIndex: 1 }] });
  assert.equal(parsed.features[2].parentIndex, 0);
  assert.equal(featureEnvelope.safeParse({ features: [] }).success, false);
  assert.match(featureOutputFailureReason({ detail: "truncated_answer" }), /截断/);
  assert.match(featureOutputFailureReason({ detail: "empty_answer" }), /未返回/);
});
