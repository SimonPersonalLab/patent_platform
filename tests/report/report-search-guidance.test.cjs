require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

test("复核页完整显示检索式，长内容可滚动且不需要展开", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ReportSearchGuidance } = require("../../src/modules/report/components/report-search-guidance.tsx");
  const formula = "电机 AND ".repeat(1000) + "电池";
  const html = renderToStaticMarkup(ReportSearchGuidance({ formula }));
  assert.ok(html.includes(formula));
  assert.match(html, /overflow-y-auto/);
  assert.doesNotMatch(html, /<details|<textarea|<button|复制完整检索式/);
});

test("逐特征界面保留检索式并隐藏内部检索与分类说明", () => {
  const context = { exports: {}, require(name) {
    if (name === "react") return { useState: () => ["", () => {}] };
    if (name === "../domain/report-keyword-formula") return require("../../src/modules/report/domain/report-keyword-formula.ts");
    if (name === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    return { Button: "button" };
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/report/components/report-search-guidance.tsx", "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText, context);
  for (const mode of ["keyword", "hybrid"]) {
    const plan = { mode: "feature-semantic", retrievalMethod: mode, relevanceMethod: "retrieval-feature-count", features: [{}, {}], routes: [{ id: "F1", searchMode: "keywords_ipc", keywords: ["电机"], ipcCodes: ["H02K1/16"], formula: 'TIAB=("电机") AND IPC=(H02K1/16)' }] };
    const tree = context.exports.ReportSearchGuidance({ formula: "", plan });
    const serialized = JSON.stringify(tree);
    assert.doesNotMatch(serialized, /首轮|召回|排序|程序按命中特征集合初判/);
    assert.ok(serialized.includes("(H02K1/16)"));
    assert.ok(!serialized.includes("TIAB="));
  }
});

test("旧报告的组合初筛提示不再暗示全文分析未完成", () => {
  const context = { exports: {}, require(name) {
    if (name === "react") return { useState: () => ["", () => {}] };
    if (name === "../domain/report-keyword-formula") return require("../../src/modules/report/domain/report-keyword-formula.ts");
    if (name === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
    return { Button: "button" };
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/report/components/report-search-guidance.tsx", "utf8"), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText, context);
  const tree = context.exports.ReportSearchGuidance({ formula: "", warnings: ["程序推荐组合超出两至三篇自动分类范围，已保留初判草案，需复核复杂组合。"] });
  const serialized = JSON.stringify(tree);
  assert.match(serialized, /检索初筛/);
  assert.match(serialized, /不代表全文比对未完成/);
  assert.doesNotMatch(serialized, /程序推荐组合超出/);
});

test("检索报告执行用户确认的原式，仅限制前十篇，不附加隐含查询条件", async () => {
  const source = ts.createSourceFile("workflow.ts", fs.readFileSync("src/modules/report/server/workflows/report-workflow.ts", "utf8"), ts.ScriptTarget.Latest, true);
  function find(node, predicate) { return predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate)); }
  const declaration = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "searchPatentsStep");
  const execute = declaration.initializer.arguments[0].properties.find(prop => prop.name?.getText(source) === "execute");
  const calls = [];
  const context = { exports: {}, z: { string: () => ({ trim() { return this; }, min() { return this; }, max() { return this; }, parse: text => text }) },
    searchStrategySchema: { parse: value => value }, parsePatentFormula: require("../../src/modules/patent-search/domain/formula.ts").parsePatentFormula,
    buildRetrievalPlan: () => ({}), searchPatents: async query => { calls.push(query); return { total: 35, items: Array.from({ length: 10 }, (_, index) => ({ id: String(index) })) }; },
  };
  vm.runInNewContext(ts.transpileModule(`exports.execute = ${execute.initializer.getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  const formula = '(TIAB-DWPI=("汽车" OR "电池"))AND(IPC=(H01M))';
  const result = await context.exports.execute({ inputData: { strategy: {}, disclosure: {}, generatedFormula: formula } });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ formula, sortBy: "relevance", limit: 10, offset: 0 }]);
  assert.equal(result.retrievalRounds[0].total, 35);
  assert.equal(result.retrievalRounds[0].returned, 10);
  const union = '("汽车" AND NOT "燃油") OR (IPC=H01M)';
  context.searchPatents = async query => {
    calls.push(query);
    return { total: 1, items: [{ id: "D1", retrievalRouteIds: ["formula-group:0", "formula-group:1"] }] };
  };
  const grouped = await context.exports.execute({ inputData: { strategy: {}, disclosure: {}, generatedFormula: union } });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), { formula: union, sortBy: "relevance", limit: 10, offset: 0, traceFormulaGroups: true });
  assert.deepEqual(grouped.searchResult.items[0].retrievalRouteIds, ["formula-group:0", "formula-group:1"]);
});
