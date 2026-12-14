require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { unsupportedOptimizationNumbers: unsupported } = require("../../src/modules/disclosure/domain/optimization-numbers.ts");
test("段落重编号和列表编号不当作技术数值，也不能为新增数值提供依据", () => {
 assert.deepEqual(unsupported("[0002]原文。", "技术方案。", "[0003]整理后的原文。\n1. 第一项。\n2. 第二项。"), []);
 assert.deepEqual(unsupported("[0030]原文。", "", "效率提高30%。"), ["30%"]);
});
test("数值百分号和全角数字排版变化允许，数值或符号变化仍拦截", () => {
 assert.deepEqual(unsupported("效率为３０％，温度-10℃。", "", "效率为30 %，温度-10℃。"), []);
 assert.deepEqual(unsupported("降低10摄氏度，温度-10℃。", "", "降低1摄氏度，温度+10℃。"), ["1", "+10"]);
});
