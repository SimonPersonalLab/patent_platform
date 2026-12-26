require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const { ReportSearchGuidance } = require("../../src/modules/report/components/report-search-guidance.tsx");

test("复核页不展示已存检索式，也不从特征计划拼接检索式或保留空卡片", () => {
  const plan = { mode: "feature-semantic", features: [{ id: "F1" }],
    routes: [{ featureId: "F1", searchMode: "keywords_ipc", keywords: ["电机"], ipcCodes: ["H02K1/16"] }] };
  for (const props of [{ formula: "电机 AND 电池" }, { plan }, { plan, warnings: [] }])
    assert.equal(ReportSearchGuidance(props), null);
});

test("复核页仅保留检索待核对项，继续按层级编号指明相关特征", () => {
  const plan = { mode: "feature-semantic", features: [{ id: "F1" }], routes: [],
    targetStructure: { features: [{ id: "F1", hierarchyLevel: "L1" }] } };
  const notice = ReportSearchGuidance({ plan, warnings: ["请核对 F1 的检索范围"] });
  assert.equal(notice.props.label, "检索待核对项");
  assert.deepEqual(notice.props.messages, ["请核对 L1-01 的检索范围"]);
});

test("旧报告的组合初筛提示不再暗示全文分析未完成", () => {
  const notice = ReportSearchGuidance({ warnings: ["程序推荐组合超出两至三篇自动分类范围，已保留初判草案，需复核复杂组合。"] });
  assert.match(notice.props.messages[0], /检索初筛.*不代表全文比对未完成/);
  assert.doesNotMatch(notice.props.messages[0], /程序推荐组合超出/);
});

test("检索报告复用统一检索，保留原式、分组和显式限定", async () => {
  const source = ts.createSourceFile("workflow.ts", fs.readFileSync("src/modules/report/server/workflows/report-workflow.ts", "utf8"), ts.ScriptTarget.Latest, true);
  function find(node, predicate) { return predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate)); }
  const declaration = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "searchPatentsStep");
  const execute = declaration.initializer.arguments[0].properties.find(prop => prop.name?.getText(source) === "execute");
  const calls = [];
  const context = { exports: {}, z: { string: () => ({ trim() { return this; }, min() { return this; }, max() { return this; }, parse: text => text }) },
    searchStrategySchema: { parse: value => value }, parsePatentFormula: require("../../src/modules/patent-search/domain/formula.ts").parsePatentFormula,
    buildRetrievalPlan: () => ({}), sharedSearch: require("../../src/modules/patent-search/domain/search-units.ts").sharedSearch,
    retrieveManualPatents: async (state, query) => { calls.push(query); return state; },
  };
  vm.runInNewContext(ts.transpileModule(`exports.execute = ${execute.initializer.getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  const formula = '(TIAB-DWPI=("汽车" OR "电池"))AND(IPC=(H01M))';
  const result = await context.exports.execute({ inputData: { strategy: {}, disclosure: {}, generatedFormula: formula } });
  assert.equal(result.manualSearch.formula, formula);
  assert.deepEqual(Array.from(result.manualSearch.ipcCodes), []);
  assert.equal(result.manualSearch.exploration.mode, "hybrid");
  const union = '("汽车" AND NOT "燃油") OR (IPC=H01M)';
  const grouped = await context.exports.execute({ inputData: { strategy: {}, disclosure: {}, generatedFormula: union } });
  assert.equal(grouped.manualSearch.formula, union);
  assert.equal(grouped.manualSearch.exploration.semanticText, "汽车");
  assert.equal(calls.length, 2);
});
