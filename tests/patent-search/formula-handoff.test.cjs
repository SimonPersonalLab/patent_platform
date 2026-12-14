require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { openFormulaInWorkbench, takeIncomingFormula } = require("../../src/modules/patent-search/client/formula-handoff.ts");
const { buildPatentSearchFormula } = require("../../src/modules/patent-search/domain/formula-builder.ts");
const { lexicalQuery, keywordFields } = require("../../src/modules/patent-search/domain/query.ts");
const { compilePatentFormula } = require("../../src/modules/patent-search/domain/formula.ts");
const { featurePlanFormula, reportFormulaQuery } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { ReportSearchGuidance } = require("../../src/modules/report/components/report-search-guidance.tsx");
const { ReportFeatureFormulaEditor } = require("../../src/modules/report/components/report-feature-formula-editor.tsx");

const formula = '("电池" AND NOT "铅酸" AND H01M) OR ("电机" AND H02K)';

test("应用操作仅向新标签页传递一次草稿，网址不含技术信息，未确认不查询", (t) => {
  const storage = new Map();
  const target = {
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    location: { replace(url) { this.href = url; } },
  };
  global.window = { open: (url, name) => {
    assert.equal(url, "about:blank");
    assert.equal(name, "_blank");
    return target;
  } };
  t.after(() => { delete global.window; });
  openFormulaInWorkbench(formula);
  assert.equal(target.opener, null);
  assert.equal(target.location.href, "/patent-search");
  global.window = target;
  assert.equal(takeIncomingFormula(), formula);
  assert.equal(takeIncomingFormula(), null);
  assert.equal(storage.size, 0);
  global.window = { open: () => null };
  assert.throws(() => openFormulaInWorkbench(formula), /允许弹窗/);
});

test("逐特征简式在工作台与报告执行相同的全文、IPC、NOT 和跨分支 OR 逻辑", () => {
  const routes = [
    { formulaMode: "manual", formula: '"电池" AND NOT "铅酸" AND H01M' },
    { searchMode: "keywords_ipc", keywords: ["电机"], ipcCodes: ["H02K"] },
    { searchMode: "keywords", keywords: ["H01M"], ipcCodes: ["G06F"] },
  ];
  const combined = featurePlanFormula({ routes });
  assert.doesNotMatch(combined, /G06F/);
  const query = lexicalQuery({ searchScope: "all", formula: combined });
  assert.deepEqual(query, reportFormulaQuery(combined));
  assert.deepEqual(query.bool.should[1].multi_match.fields, keywordFields("all"));
  const params = [];
  const sql = compilePatentFormula(formula, params);
  assert.deepEqual(params, ["%电池%", "%铅酸%", "H01M%", "%电机%", "H02K%"]);
  assert.match(sql, /NOT .*patent_ipc.* OR .*patent_ipc/);
});

test("旧模板显式标题摘要、说明书与分类号的范围不会扩大", () => {
  const legacy = buildPatentSearchFormula(["温控"], ["H01M"]);
  const query = lexicalQuery({ formula: legacy, searchScope: "all" });
  assert.deepEqual(query.bool.must[0].multi_match.fields, ["title", "abstract"]);
  assert.deepEqual(query.bool.must[1], { prefix: { ipc_codes: "H01M" } });
  assert.deepEqual(lexicalQuery({ formula: "DESC=电池", searchScope: "all" }).multi_match.fields, ["description_text"]);
  assert.deepEqual(lexicalQuery({ formula: '"电池"' }).multi_match.fields, ["title", "abstract"]);
});

test("报告内直接修改、核对检索式，不再跳出到独立检索工作台", () => {
  const editor = renderToStaticMarkup(createElement(ReportFeatureFormulaEditor, { formula, label: "F1" }));
  assert.doesNotMatch(editor, /应用到专利检索/);
  assert.match(editor, /修改/);
  const report = renderToStaticMarkup(createElement(ReportSearchGuidance, { formula }));
  assert.doesNotMatch(report, /应用到专利检索/);
  assert.match(report, /检索式正文/);
  assert.doesNotMatch(report, /复制完整检索式/);
});
