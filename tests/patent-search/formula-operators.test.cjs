require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getFormulaOperators, replaceFormulaOperator } = require("../../src/modules/patent-search/domain/formula-operators.ts");
const { parsePatentFormula } = require("../../src/modules/patent-search/domain/formula.ts");

test("选择NOT生成排除条件，重新编辑可移除NOT，不影响引号中的NOT", () => {
  const formula = '"电机" AND ("电池" OR "锂电池")';
  const next = replaceFormulaOperator(formula, 0, "AND NOT");
  assert.deepEqual(getFormulaOperators(next).map(item => item.value), ["AND NOT", "OR"]);
  const tree = parsePatentFormula(next);
  assert.equal(tree.type, "and");
  assert.equal(tree.right.type, "not");
  assert.equal(tree.right.child.type, "or");
  const restored = replaceFormulaOperator(next, 0, "OR");
  assert.doesNotMatch(restored, /NOT/);
  assert.equal(parsePatentFormula(restored).type, "or");
  assert.deepEqual(getFormulaOperators('"NOT AND OR" AND NOT "电池"').map(item => item.value), ["AND NOT"]);
});

test("下拉切换保留分组和关键词，并改变实际检索逻辑", () => {
  const formula = '(TIAB-DWPI=(("电机" AND "转子") OR "磁桥"))AND(IPC=(H02K OR H02P))';
  assert.deepEqual(getFormulaOperators(formula).map(x => x.value), ["AND", "OR", "AND", "OR"]);
  const next = replaceFormulaOperator(formula, 0, "OR");
  assert.equal(parsePatentFormula(formula).left.left.type, "and");
  assert.equal(parsePatentFormula(next).left.left.type, "or");
  assert.equal(next, formula.replace('"电机" AND "转子"', '"电机"  OR  "转子"'));
  assert.doesNotThrow(() => parsePatentFormula(replaceFormulaOperator(next, 2, "OR")));
});

test("不修改引号内关系词或英文词，兼容中文及 IPC 大类紧连写法", () => {
  const formula = '(TIAB=("AND OR" OR BRAND OR 电机AND转子))AND(IPC=(BORFORGORH))';
  assert.deepEqual(getFormulaOperators(formula).map(x => x.value), ["OR", "OR", "AND", "AND", "OR", "OR", "OR"]);
  const next = replaceFormulaOperator(formula, 2, "OR");
  assert.ok(next.includes('"AND OR" OR BRAND OR 电机 OR 转子'));
  assert.doesNotThrow(() => parsePatentFormula(next));
  assert.equal(replaceFormulaOperator(formula, 100, "AND"), formula);
});
