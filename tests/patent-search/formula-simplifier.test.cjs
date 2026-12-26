require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePatentFormula, validateWorkbenchFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const { simplifyPatentFormula: simplify } = require("../../src/modules/patent-search/domain/formula-simplifier.ts");
const { featurePlanFormula, originalPlanFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { featureHistoryFields } = require("../../src/modules/patent-search/domain/feature-history.ts");

function truthTable(formula, simplified) {
  const keys = new Set();
  function compile(node) {
    if (node.type === "term") {
      const key = JSON.stringify([node.field, node.value]);
      keys.add(key);
      return active => active.has(key);
    }
    if (node.type === "not") {
      const child = compile(node.child);
      return active => !child(active);
    }
    const left = compile(node.left), right = compile(node.right);
    return node.type === "and" ? active => left(active) && right(active) : active => left(active) || right(active);
  }
  const before = compile(parsePatentFormula(formula, "FULL"));
  const after = compile(parsePatentFormula(simplified, "FULL"));
  const fields = [...keys];
  for (let bits = 0; bits < 2 ** fields.length; bits++) {
    const active = new Set(fields.filter((_, i) => bits & (1 << i)));
    assert.equal(before(active), after(active), formula + " → " + simplified + " / " + bits);
  }
}

test("布尔化简支持提取公因子及对偶式、去重、吸收、双重否定和互补项", () => {
  for (const [formula, expected] of [
    ["(A AND B) OR (A AND C)", "A AND (B OR C)"],
    ["(B OR A) AND (A OR C)", "A OR (B AND C)"],
    ["(A AND B) OR (C AND A) OR D", "(A AND (B OR C)) OR D"],
    ["(A AND B) OR (A AND C) OR (A AND D)", "A AND (B OR C OR D)"],
    ["(A AND B) OR (B AND A)", "A AND B"],
    ["A AND (B OR A)", "A"],
    ["(A AND B AND C) OR (B AND A)", "B AND A"],
    ["A OR A OR B OR A", "A OR B"],
    ["CN212485369U OR CN212485369U", '"CN212485369U"'],
    ["A AND NOT NOT B", "A AND B"],
    ["(A AND B) OR (A AND NOT B)", "A"],
    ["(A OR B) AND (A OR NOT B)", "A"],
    ["A OR (NOT A AND B)", "A OR B"],
    ["A AND (NOT A OR B)", "A AND B"],
    ["(A OR NOT A) AND C", "C"],
    ["(A AND NOT A) OR C", "C"],
    ["A AND NOT (B OR B)", "A AND NOT B"],
    ["(A AND NOT B) OR (A AND NOT C)", "A AND NOT (B AND C)"],
    ["(A AND NOT B) OR (C AND NOT B)", "NOT B AND (A OR C)"],
  ]) {
    const result = simplify(formula);
    assert.equal(result, expected, formula);
    assert.equal(simplify(result), result);
    truthTable(formula, result);
  }
});

test("按字段、原词和否定范围判断等价，保留 IPC/CPC、短语和形似分类号的全文词", () => {
  for (const formula of [
    'TI="电池" OR CL="电池"', 'TIAB="电池" AND "电池"', 'IPC=H01M OR CPC=H01M',
    'PA="A AND B" OR TI="A AND B"', '"H01M" OR H01M', 'TI="ABC" OR TI="abc"',
    '("电池" AND NOT "液冷") OR ("液冷" AND NOT "电池")', 'TIAB=电池 OR TI=电池',
  ]) assert.equal(simplify(formula), formula);
  for (const formula of [
    '(TI="装置" AND CL="控制") OR (TI="装置" AND DESC="控制")',
    '("H01M" AND H01M) OR ("H01M" AND H02K)',
    '(PA="A AND B" AND TI=电机) OR (PA="A AND B" AND NOT AB=泵)',
    '(TIAB-DWPI=(锂电池 OR 电芯) AND H01M) OR (TIAB=(电芯 OR 锂电池) AND B60L)',
    '(IPC=H01M* AND CPC=H01M) OR (IPC=H01M* AND PN=CN123456)',
    '("A=B" AND "NOT") OR ("A=B" AND "AND")',
    '("A" AND NOT ("B" OR "C")) OR ("A" AND "D")',
  ]) {
    const result = simplify(formula);
    assert.notEqual(result, formula, formula);
    truthTable(formula, result);
  }
});

test("未完成、无正向词、恒真、恒假、超限和无可化简内容时不改写输入", () => {
  for (const source of ["", "A AND", "A AND (A OR B", "NOT A", "A OR NOT A", "A AND NOT A",
    "A AND A OR NOT A", "A AND NOT A AND C", "NOT B OR (X AND NOT X)", "A OR A OR TI=*",
    "bad=A OR bad=A", '  ((TI="电机")) OR ((H01M))  ', "电".repeat(2001), "A AND ".repeat(126) + "A",
  ]) assert.equal(simplify(source), source);
});

test("组合和历史使用同一化简结果，保留用户各条原式与字段，互不覆盖", () => {
  const routes = ["液冷", "风冷"].map(kw => ({ keywords: ["电池", kw], ipcCodes: ["H01M"],
    keywordScopes: [{ keyword: "电池", fields: ["TI"] }], searchMode: "keywords_ipc" }));
  const plan = { routes };
  const backup = structuredClone(plan);
  const original = originalPlanFormula(plan);
  const result = featurePlanFormula(plan);
  assert.equal(result, 'TI="电池" AND H01M AND ("液冷" OR "风冷")');
  assert.equal(featureHistoryFields(plan).formula, result);
  assert.deepEqual(plan, backup);
  truthTable(original, result);
  truthTable(originalPlanFormula(plan, "AND"), featurePlanFormula(plan, "AND"));
});

test("固定种子生成 1000 个嵌套式，对每个式子的所有字段真值组合逐一比较", () => {
  let seed = 1401;
  const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const terms = ["A", "B", "TI=A", "AB=A", "H01M", '"H01M"'];
  function expr(depth) {
    if (!depth || !random(4)) return terms[random(terms.length)];
    if (!random(4)) return "NOT (" + expr(depth - 1) + ")";
    return "(" + expr(depth - 1) + (random(2) ? " AND " : " OR ") + expr(depth - 1) + ")";
  }
  let reduced = 0;
  for (let i = 0; i < 1000; i++) {
    const formula = "A OR " + expr(4);
    const result = simplify(formula);
    validateWorkbenchFormula(result);
    assert.equal(simplify(result), result, formula);
    truthTable(formula, result);
    if (result !== formula) reduced++;
  }
  assert.ok(reduced > 200);
});
