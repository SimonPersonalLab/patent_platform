require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePatentFormula, validateWorkbenchFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const { readFormulaGroups, changeRelation, changeRelations, keywordLiteral, appendCondition, appendGroup, removeCondition, replaceSpan } = require("../../src/modules/patent-search/domain/formula-groups.ts");

test("逐特征分组保留同义词、引号中的括号和英文连接词，只切换指定层级", () => {
  const text = '  ((("激光雷达" OR "IMU") AND "二维地图" AND "地图 (更新)")) OR (("地图编辑" AND "AND OR")) OR (("实时建图" AND "ROS"))  ';
  const { rows, joins } = readFormulaGroups(text);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].terms.map(item => item.text), ["激光雷达", "IMU", "二维地图", "地图 (更新)"]);
  assert.equal(rows[1].terms[1].text, "AND OR");
  assert.equal(changeRelations(text, joins, "AND"), text.replaceAll(")) OR ((", ")) AND (("));
  assert.equal(changeRelations(text, rows[0].direct, "OR"), text.replace('AND "二维地图" AND', 'OR "二维地图" OR'));
  const changed = changeRelation(text, rows[0].operators[0], "AND NOT");
  assert.equal(changed, text.replace('OR "IMU"', 'AND NOT "IMU"'));
  const back = changeRelation(changed, readFormulaGroups(changed).rows[0].operators[0], "OR");
  assert.equal(back, text);
  assert.deepEqual(parsePatentFormula(back), parsePatentFormula(text));
});

test("修改字段内检索词时保留限定、IPC 和原有排除关系", () => {
  const text = '(TIAB-DWPI=(("电机" AND "转子") OR "磁桥"))AND NOT(IPC=(H02K OR H02P))';
  const { rows, joins } = readFormulaGroups(text);
  const keyword = rows[0].terms[1];
  const ipc = rows[1].terms[0];
  assert.equal(replaceSpan(text, keyword, keywordLiteral("伺服 转子", keyword)), text.replace("转子", "伺服 转子"));
  assert.equal(replaceSpan(text, ipc, keywordLiteral("H01M", ipc)), text.replace("H02K", "H01M"));
  assert.equal(changeRelations(text, joins, "OR"), text.replace("AND NOT(", " OR NOT ("));
  assert.equal(removeCondition(text, rows[0].terms[0].removal), text.replace('"电机" AND ', ""));
  assert.equal(removeCondition(text, ipc.removal), text.replace("H02K OR ", ""));
  assert.throws(() => keywordLiteral('" OR "'), /双引号/);
});

test("移除条件不吞掉相邻排除条件，新增、删除整组后语义可恢复", () => {
  const text = '(("电机" AND NOT "电池" AND "转子")) OR (("磁桥" AND "磁钢"))';
  const { rows } = readFormulaGroups(text);
  assert.equal(removeCondition(text, rows[0].terms[0].removal), text.replace('"电机" AND ', ""));
  const appended = appendGroup(text, readFormulaGroups(text), "A OR B", "OR");
  const next = readFormulaGroups(appended);
  assert.equal(next.rows.length, 3);
  assert.equal(next.rows[2].terms[0].text, "A OR B");
  assert.equal(removeCondition(appended, next.rows[2].removal), text);
  assert.equal(parsePatentFormula(appendGroup(text, readFormulaGroups(text), "电磁铁", "AND")).left.type, "or");
  assert.throws(() => validateWorkbenchFormula(removeCondition("A AND NOT B", readFormulaGroups("A AND NOT B").rows[0].terms[0].removal)), /正向/);
});

test("手写混合关系、无空格连接词、紧连 IPC、重复词以及引号中的运算符按位置修改", () => {
  const text = '电机AND转子 OR "电机" AND NOT "AND"';
  const { rows } = readFormulaGroups(text);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].terms.map(term => term.text), ["电机", "转子", "电机", "AND"]);
  assert.equal(replaceSpan(text, rows[0].terms[2], '"直流电机"'), text.replace('"电机"', '"直流电机"'));
  const next = appendCondition(text, rows[0], "永磁", "AND");
  assert.equal(parsePatentFormula(next).left.type, "or");
  const ipc = readFormulaGroups("IPC=(BORFORGORH)");
  assert.deepEqual(ipc.rows[0].terms.map(term => term.text), ["B", "F", "G", "H"]);
  assert.throws(() => readFormulaGroups('"电机" AND ("转子"'), /括号/);
  assert.throws(() => readFormulaGroups('"电机" AND'), /缺少/);
});
