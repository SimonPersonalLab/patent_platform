require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeInventionName } = require("../../src/modules/disclosure/domain/material-basic-info.ts");
const { parsedDisclosureSchema } = require("../../src/modules/disclosure/contracts/parsed.ts");
const { searchStrategyFieldsSchema } = require("../../src/modules/patent-search/contracts/agent.ts");

test("检索策略主题在保存前去除完整重复", () => {
  assert.equal(searchStrategyFieldsSchema.shape.topic.parse("散热锂电池散热锂电池"), "散热锂电池");
});

test("专利名称清理54标记及完整重复，不改变标题内部技术用词", () => {
  const title = "一种氢能供电装置的抗震防护结构";
  assert.equal(normalizeInventionName(`(54) ${title}${title}`), title);
  assert.equal(normalizeInventionName("散热锂电池散热锂电池"), "散热锂电池");
  assert.equal(normalizeInventionName(`（54）发明名称：${title}\n${title}\n${title}`), title);
  assert.equal(normalizeInventionName("一种电池与电池管理系统的连接结构"), "一种电池与电池管理系统的连接结构");
  assert.equal(normalizeInventionName("一种装置\n一种装置的控制方法"), "一种装置\n一种装置的控制方法");
  assert.equal(normalizeInventionName("一种装置（54个连接点）"), "一种装置（54个连接点）");
  assert.equal(normalizeInventionName("一种 CAN bus 控制装置 一种 CAN bus 控制装置"), "一种 CAN bus 控制装置");
  assert.equal(normalizeInventionName(""), "");
});

test("解析结果统一规范名称，原文及其他字段不受影响", () => {
  const title = "一种氢能供电装置的抗震防护结构";
  const original = `(54) ${title}${title}`;
  const result = parsedDisclosureSchema.parse({ inventionName: original, technicalField: "机械", backgroundTechnology: "", technicalProblem: "", technicalSolution: "重复内容不自动删除。重复内容不自动删除。", beneficialEffects: "", keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 100, sourceBlocks: [{ id: "P1", text: original, locator: "首页" }] });
  assert.equal(result.inventionName, title);
  assert.equal(result.sourceBlocks[0].text, original);
  assert.equal(result.technicalSolution, "重复内容不自动删除。重复内容不自动删除。");
});
