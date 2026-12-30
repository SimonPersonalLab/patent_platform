require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { independentFormulaGroups } = require("../../src/modules/patent-search/domain/formula-groups.ts");
const { formulaMethod, featureResultSources, filterResultSources, reportResultSources, strategyResultSources, strategyPageSourceIds } = require("../../src/modules/report/domain/result-sources.ts");
const { legacyReportTask } = require("../../src/modules/report/server/legacy-workspace.ts");
const { ReportPatentSelection } = require("../../src/modules/report/components/report-patent-selection.tsx");
const { retrieveManualPatents } = require("../../src/modules/report/server/manual-search.ts");
const pg = require("../../src/infrastructure/database/patent-store.ts");

const features = ["电池组件", "受控冷却"].map((text, i) => ({
  id: "F" + i, text, importance: "CORE", isInnovation: true, synonyms: [],
}));
const routes = [
  { featureId: "F0", id: "a:1", keywords: ["锂电池"], ipcCodes: ["H01M"], searchMode: "keywords" },
  { featureId: "F0", id: "a:2", keywords: ["备用"], ipcCodes: ["H01M"], searchMode: "ipc" },
  { featureId: "F1", id: "b", keywords: ["散热"], ipcCodes: ["F28F"], searchMode: "keywords_ipc" },
].map(item => ({ ...item, purpose: "SEMANTIC", keywordMatch: "all", label: item.id }));
const retrievalPlan = { mode: "feature-semantic", features, routes };
const item = (index, ...retrievalRouteIds) => ({
  id: "D" + index, docNumber: String(123456780 + index), kind: "A", title: "候选" + index, ipcCodes: ["H01M"],
  applicant: "公司", pubDate: "", abstract: "", retrievalRouteIds,
});

test("按实际执行的路线区分检索方式，停用 IPC 不计入，语义补充不冒充检索式命中", () => {
  const sources = featureResultSources(retrievalPlan);
  assert.deepEqual(sources.map(s => s.method), ["keywords", "ipc", "keywords_ipc"]);
  assert.deepEqual(sources.map(s => s.formula), ['("锂电池")', "(H01M)", '("散热") AND (F28F)']);
  const hits = new Set(["a:1:keyword", "a:1:semantic", "a:2:keyword", "b:keyword", "b:fulltext", "fake:keyword"]);
  const report = reportResultSources({ retrievalPlan }, hits);
  assert.deepEqual(report.map(s => s.method), ["keywords", "semantic", "ipc", "keywords_ipc"]);
  assert.equal(report[1].formula, "");
  assert.deepEqual(filterResultSources(report, { featureId: "F0", method: "ipc" }).map(s => s.id), ["a:2:keyword"]);
  assert.deepEqual(filterResultSources(report, { featureId: "F0", method: "keywords_ipc" }), []);
  assert.deepEqual(reportResultSources({ retrievalPlan }, new Set(["b:fulltext"])), []);
});

test("手写检索式只按外层独立 OR 组归因，排除词、字段条件与共同限制不拆开", () => {
  const group = '("电池 OR BAT" AND NOT "铅酸")';
  const formula = group + ' OR ((G01S) OR (G01C)) OR (TI="温度" AND IPC=G01K)';
  assert.deepEqual(independentFormulaGroups(formula), [group, "((G01S) OR (G01C))", '(TI="温度" AND IPC=G01K)']);
  for (const raw of ['("电池" OR "电芯") AND (H01M)', '("电池") AND ("电芯") OR (H01M)',
    '(TI="控制") OR NOT (IPC=G01S)', '((NOT "通信")) OR ("跟踪")', 'TIAB=("电池" OR "电芯")'])
    assert.deepEqual(independentFormulaGroups(raw), []);
  assert.equal(formulaMethod('"电池" AND NOT IPC=G01S'), "keywords");
  assert.equal(formulaMethod('"控制" OR IPC=G01S'), "formula");
  assert.equal(formulaMethod('"控制" AND (IPC=G01S OR IPC=G01C)'), "keywords_ipc");
  assert.equal(formulaMethod('"控制" OR ("跟踪" AND IPC=G01S)'), "formula");
  assert.equal(formulaMethod('("IPC" OR "G01S")'), "keywords");
  assert.deepEqual(reportResultSources({ manualSearch: { formula } }, new Set(["formula-group:1", "formula-group:2"]))
    .map(s => s.method), ["ipc", "keywords_ipc"]);
});

test("按来源过滤发生在分页之前，跨组命中只展示一次，旧无来源不猜测，已选不丢失", () => {
  const items = Array.from({ length: 12 }, (_, i) => item(i, "a:1:keyword"));
  items.push(item(12, "a:1:keyword", "a:2:keyword", "b:keyword"), item(13, "a:2:keyword"), item(14));
  const render = (resultFilter, onlySelected = false, filter = "") => renderToStaticMarkup(createElement(ReportPatentSelection, {
    items, state: { retrievalPlan, searchResult: { items, total: items.length } },
    ids: ["D0", "D12"], conversationId: "conversation", view: { resultFilter, onlySelected, filter, page: 1 },
  }));
  const initial = render({});
  assert.equal((initial.match(/<select/g) || []).length, 3);
  assert.match(initial, /aria-label="检索式类型"/);
  assert.doesNotMatch(initial, /清除来源筛选/);
  assert.match(initial, /<option value="a:1">F0 电池组件<\/option>/);
  assert.doesNotMatch(initial, /筛选同来源专利|命中来源/);
  const exact = render({ routeId: "a:2:keyword" });
  assert.match(exact, /aria-label="检索方式".*aria-label="技术特征"/);
  assert.match(exact, /<option value="a:2" selected="">F0 电池组件<\/option>/);
  assert.match(exact, /<option value="b">F1 受控冷却<\/option>/);
  assert.equal((exact.match(/type="checkbox"/g) || []).length, 2);
  const ipc = render({ method: "ipc" });
  assert.match(ipc, /清除来源筛选/);
  assert.equal((ipc.match(/type="checkbox"/g) || []).length, 2);
  assert.match(ipc, /候选12.*候选13/s);
  assert.doesNotMatch(ipc, /命中来源|筛选同来源专利/);
  assert.match(ipc, /只看已选 \(2\)/);
  assert.doesNotMatch(ipc, /下一页|候选14/);
  assert.equal((render({ method: "ipc" }, true).match(/type="checkbox"/g) || []).length, 1);
  assert.match(render({ routeId: "b:keyword" }, false, "候选13"), /没有符合筛选条件/);
  assert.equal((render({ featureId: "F0" }).match(/type="checkbox"/g) || []).length, 10);
});

test("独立检索的 OR 分组按原编号归属，单组、旧筛选和多通道均可还原", () => {
  const sources = strategyResultSources({ formula: '("电池") OR (G01K) OR (F28F)' });
  const hit = { retrievalRouteIds: ["formula-group:0", "formula-group:1"], matchSources: ["keyword"] };
  assert.deepEqual(strategyPageSourceIds(sources, {}, hit), hit.retrievalRouteIds);
  assert.deepEqual(strategyPageSourceIds(sources, {}, { matchSources: ["keyword"] }), []);
  assert.deepEqual(strategyPageSourceIds(sources, { method: "ipc" }, hit), ["formula-group:1", "formula-group:2"]);
  assert.deepEqual(strategyPageSourceIds(sources, { routeId: "formula-group:2" }, {}), ["formula-group:2"]);
  assert.deepEqual(strategyPageSourceIds(strategyResultSources({ keywords: ["电池"] }, true), {},
    { matchSources: ["keyword", "semantic"] }), ["manual:keyword", "manual:semantic"]);
});

test("从独立检索历史恢复准确的页范围，保留完整编辑计划且能识别空结果", () => {
  const data = {
    keywords: ["锂电池"], formula: '("锂电池")', featureSearch: { retrievalPlan, resultFilter: { method: "ipc" } },
    results: [{ id: "db", publicationNumber: "CN123456789A", title: "专利", retrievalRouteIds: ["a:2","b","unknown"] }],
  };
  const restore = () => legacyReportTask({ id: "legacy", title: "技术方案", type: "search_formula", searchResults: data });
  const { state } = restore();
  assert.equal(state.generatedFormula, "(H01M)");
  assert.equal(state.retrievalPlan.routes.length, 3);
  assert.deepEqual(state.searchResult.items[0].retrievalRouteIds, ["a:2:keyword"]);
  data.results = [];
  assert.equal(restore().currentStage, "document-selection");
  data.featureSearch.resultFilter = { routeId: "unknown" };
  assert.equal(restore(), null);
});

test("手写检索式转入报告时保留已有的命中分组，旧结果不推测分组", () => {
  const entry = { id: "db", publicationNumber: "CN123456789A", title: "专利" };
  const searchResults = {
    keywords: ["锂电池"], formula: '("锂电池") OR (G01K)',
    results: [{ ...entry, retrievalRouteIds: ["formula-group:1", "unknown"] }, { ...entry, id: "old" }],
  };
  const { state } = legacyReportTask({ id: "legacy", title: "技术方案", type: "search_formula", searchResults });
  assert.deepEqual(state.searchResult.items[0].retrievalRouteIds, ["formula-group:1"]);
  assert.equal(state.searchResult.items[1].retrievalRouteIds, undefined);
});

test("没有特征计划的旧记录保留命中通道，并区分同通道的多个来源", () => {
  const items = [item(1, "R1:semantic", "R2:keyword"), item(2, "R3:keyword")];
  const html = renderToStaticMarkup(createElement(ReportPatentSelection, {
    items, state: {}, ids: [], conversationId: "old",
    view: { resultFilter: { routeId: "R2:keyword" }, onlySelected: false, filter: "", page: 1 },
  }));
  assert.match(html, /<option value="R2:keyword" selected="">来源 1<\/option>/);
  assert.match(html, /<option value="R3:keyword">来源 2<\/option>/);
  assert.match(html, /<option value="semantic">语义检索<\/option>/);
  assert.doesNotMatch(html, /命中来源/);
  assert.doesNotMatch(html, /候选2/);
  assert.deepEqual(reportResultSources({ manualSearch: { formula: "G01K", exploration: { mode: "formula" } } },
    new Set(["manual"])).map(source => source.id), ["manual"]);
});

test("报告按公开号附加多组条件时，PostgreSQL 复用绑定参数返回每个完整分组的命中", async t => {
  const calls = [];
  t.mock.method(pg, "getPatentPool", () => ({ connect: async () => ({
    release() {},
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("COUNT(*)")) return { rows: [{ n: 1 }] };
      return { rows: [{ id: "D1", doc_number: "123456789", kind: "A", matched_groups: [true, false, true] }] };
    },
  }) }));
  const manualSearch = { docNumber: "CN123456789A", formula: '("锂电池") OR ("跟踪" AND NOT "定位") OR (H01M)' };
  const { searchResult } = await retrieveManualPatents({ manualSearch }, manualSearch);
  const main = calls.find(c => c.sql.includes("matched_groups"));
  const count = calls.find(c => c.sql.includes("COUNT(*)"));
  assert.ok(main);
  assert.doesNotMatch(main.sql, /锂电池|H01M|跟踪|定位/);
  assert.equal(main.params.filter(value => value === "%锂电池%").length, 1);
  assert.deepEqual(main.params.slice(0, -2), count.params);
  assert.deepEqual(searchResult.items[0].retrievalRouteIds, ["formula-group:0", "formula-group:2"]);
});
