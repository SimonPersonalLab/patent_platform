require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createElement} = require("react");
const {renderToStaticMarkup} = require("react-dom/server");
const {ReportSearchStart} = require("../../src/modules/report/components/report-search-start.tsx");
const {ReportFeatureSearchEditor, isFeatureSearchReady} = require("../../src/modules/report/components/report-feature-search-editor.tsx");
const {keywordInputSchema} = require("../../src/modules/report/domain/keyword-input.ts");
const {prepareKeywordSearch, confirmKeywordSearch} = require("../../src/modules/report/server/keyword-search.ts");
const {applyReportFormula, setReportSearchMode} = require("../../src/modules/report/domain/report-keyword-formula.ts");
const {prepareSelectedReferences} = require("../../src/modules/report/server/direct-report.ts");
const {reportWorkflowContextSchema} = require("../../src/modules/report/contracts.ts");
const terms = Array.from({length: 20}, (_, i) => "冷却单元" + (i + 1));

test("三种来源独立校验，单个关键词即可生成，短文本及未上传文件不能提交", () => {
  const start = (mode, keywordText = "电池") => renderToStaticMarkup(createElement(ReportSearchStart,
    {mode, keywordText, text: "电池", file: null, busy: false}));
  const view = start("keywords");
  assert.match(view, /输入文本.*上传交底书.*输入关键词/s);
  assert.match(view, /检索关键词/);
  assert.doesNotMatch(view, /至少 20 字/);
  const disabled = /<button[^>]*disabled=""[^>]*>(?:<svg[^>]*>.*?<\/svg>)?生成检索式/;
  assert.doesNotMatch(view, disabled);
  const full = start("keywords", terms.join("，"));
  assert.match(full, /20 \/ 20 个关键词/);
  assert.doesNotMatch(full, disabled);
  const tooMany = start("keywords", [...terms, "温度传感器"].join("，"));
  assert.match(tooMany, /最多支持 20 个关键词/);
  assert.match(tooMany, disabled);
  assert.match(start("keywords", "，、 \n"), disabled);
  assert.match(start("text"), disabled);
  assert.match(start("file"), disabled);
});

test("中英文分隔符、英文短语、重复词与现有编辑器的容量限制", () => {
  assert.deepEqual(keywordInputSchema.parse("  柔性基底，碳膜、柔性基底;固态电池\nSolid State Battery,solid state battery"),
    ["柔性基底", "碳膜", "固态电池", "Solid State Battery"]);
  assert.deepEqual(keywordInputSchema.parse([...terms, terms[0]].join("、")), terms);
  for (const invalid of [" ", "；、,\n", "*", "膜".repeat(101), [...terms, "温度传感器"].join(",")])
    assert.equal(keywordInputSchema.safeParse(invalid).success, false);
});

test("20 个关键词完整生成、恢复、手动编辑和确认检索，逐特征入口仍限制 8 个", async () => {
  const {keywordPlan, manualSearch} = await prepareKeywordSearch(terms, new AbortController().signal,
    async () => [{code:"H01M"}]);
  const restored = reportWorkflowContextSchema.shape.keywordPlan.parse(keywordPlan);
  const [route] = restored.routes;
  assert.deepEqual(route.keywords, terms);
  assert.deepEqual(route.keywordQuery.terms, terms);
  assert.equal(route.keywordGroups.length, 20);
  assert.equal(route.keywordQuery.groups.length, 20);
  assert.equal(isFeatureSearchReady(restored), true);
  const quoted = terms.map(word => '"' + word + '"');
  assert.equal(manualSearch.formula, "((" + quoted.join(" AND ") + ") OR (H01M))");
  const confirm = next => confirmKeywordSearch(restored, {strategy:{topic:"电池冷却"}, retrievalPlan:{routes:[next]}});
  assert.equal(confirm(route).manualSearch.formula, manualSearch.formula);
  const group = { keywords: terms, operator: "OR" };
  const expanded = confirm({...route, keywordGroups:[group]});
  assert.deepEqual(expanded.keywordPlan.routes[0].keywordQuery.groups, [group]);
  const edited = applyReportFormula(route, quoted.join(" OR "));
  assert.equal(isFeatureSearchReady({...restored, routes:[edited]}), true);
  assert.deepEqual(confirm(edited).keywordPlan.routes[0].keywords, terms);
  assert.match(confirm(setReportSearchMode(edited, "keywords_ipc")).manualSearch.formula, /H01M/);
  assert.throws(() => confirm({...route, keywords:[...terms, "传感器"]}));
  assert.throws(() => confirm({...edited, formula:edited.formula + ' OR "传感器"'}), /20/);
  const feature = {...route, id:"feature-F1", purpose:"SEMANTIC", keywords:terms.slice(0, 9)};
  assert.equal(isFeatureSearchReady({...restored, routes:[feature]}), false);
  assert.throws(() => applyReportFormula(feature, quoted.slice(0, 9).join(" AND ")), /8/);
});

const prepare = () => prepareKeywordSearch(["柔性导电基底", "碳系导电薄膜"], new AbortController().signal,
  async () => [{code:"H01B5/14"}]);
test("关键词直接进入共用检索式编辑器，有 IPC 默认启用三种检索式，修改后按确认的表达式检索", async () => {
  const {keywordPlan, manualSearch} = await prepare();
  assert.equal(isFeatureSearchReady(keywordPlan), true);
  assert.equal(manualSearch.formula, '(("柔性导电基底" AND "碳系导电薄膜") OR (H01B5/14))');
  assert.deepEqual(manualSearch.formulaLabels.features[0].formulaSet.modes, ["keywords", "keywords_ipc", "ipc"]);
  assert.deepEqual(manualSearch.keywords, []);
  const view = renderToStaticMarkup(createElement(ReportFeatureSearchEditor, {plan:keywordPlan, stage:"queries"}));
  assert.match(view, /编辑检索条件.*柔性导电基底.*AND.*碳系导电薄膜/s);
  assert.doesNotMatch(view, /IPC 检索范围|H01B5\/14/);
  assert.doesNotMatch(view, /待分层|提取失败/);
  const confirm = route => confirmKeywordSearch(keywordPlan, {strategy:{topic:"柔性电池"}, retrievalPlan:{routes:[route]}});
  const [route] = keywordPlan.routes;
  assert.match(confirm(setReportSearchMode(route, "keywords_ipc")).manualSearch.formula, /H01B5\/14/);
  const byIpc = confirm(setReportSearchMode(route, "ipc"));
  assert.match(byIpc.manualSearch.formula, /H01B5\/14/);
  assert.doesNotMatch(byIpc.manualSearch.formula, /导电/);
  assert.deepEqual(byIpc.keywordPlan.routes[0].keywords, route.keywords);
  const changed = confirm(applyReportFormula(route, '"导电基底" OR "导电薄膜"'));
  assert.equal(changed.manualSearch.formula, '("导电基底" OR "导电薄膜")');
  assert.equal(changed.keywordPlan.routes[0].formulaMode, "manual");
  assert.throws(() => confirm({...route, formulaMode:"manual", formula:'"电池" AND'}));
});

test("仅有检索关键词时须补充技术方案再提交文献比对", async () => {
  const state = {...await prepare(), searchResult:{items:[{id:"D1",docNumber:"212485369",kind:"U"}]}};
  await assert.rejects(prepareSelectedReferences({selectedPatentIds:["D1"]},state), /请补充/);
  const technicalSolution = "在柔性导电基底上设置碳系导电薄膜，相邻单元通过蛇形导电桥连接。";
  const result = await prepareSelectedReferences({selectedPatentIds:["D1"], technicalSolution},state);
  assert.equal(result.technicalSolution, technicalSolution);
});
