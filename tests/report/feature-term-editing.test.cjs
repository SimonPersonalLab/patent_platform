require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { retrievalRouteSchema } = require("../../src/modules/patent-search/contracts/retrieval.ts");
const {
  addReportIpc, addReportKeywords, addedReportKeywords, applyReportFormula, readReportFormula,
  featureIpcOptions, renameReportTerm, selectFeatureIpc,
  rememberReportTerms, removeReportTerm, removeReportTerms, reportFeatureFormula, resetReportTerms,
  setReportSearchMode, toggleReportExpansion,
} = require("../../src/modules/report/domain/report-keyword-formula.ts");

const original = () => ({
  id: "R1", featureId: "F1", purpose: "SEMANTIC", label: "激光测距", keywordMatch: "all",
  keywords: ["激光雷达", "点云"], ipcCodes: ["G01S17/00"], keywordStatus: "ready",
  ipcCandidates: [{ code: "G01S17/00", validationStatus: "FORMAT_VALID_VERSION_UNVERIFIED" }],
});
const edit = (route, transform, ...args) => rememberReportTerms(route, transform(route, ...args));

test("新增 IPC 候选可恢复、去重和勾选，删除来源词时只清理未选的独有候选", () => {
  const base = edit(original(), addReportKeywords, "测距、定位");
  const route = retrievalRouteSchema.parse(JSON.parse(JSON.stringify({ ...base, ipcSuggestions: [
    { keyword: "测距", codes: ["G01S17/00", "G01C", "G05D", "G06F"] },
    { keyword: "定位", codes: ["G05D", "G01B"] },
  ] })));
  const options = featureIpcOptions(route);
  assert.deepEqual(options, ["G01S17/00", "G01C", "G05D", "G06F", "G01B"]);
  assert.equal(reportFeatureFormula(route), reportFeatureFormula(base));
  const selected = edit(route, selectFeatureIpc, "G06F", true);
  assert.deepEqual(featureIpcOptions(selected, options), options);
  assert.deepEqual(featureIpcOptions(retrievalRouteSchema.parse(selected)), options);
  assert.deepEqual(selected.ipcCodes, ["G06F"]);
  assert.match(reportFeatureFormula(selected), /G06F/);
  const pruned = edit(selected, removeReportTerm, "keyword", "测距");
  assert.deepEqual(pruned.ipcCodes, ["G06F"]);
  assert.deepEqual(featureIpcOptions(pruned, options), ["G01S17/00", "G05D", "G06F", "G01B"]);
  const unchecked = edit(selected, selectFeatureIpc, "G06F", false);
  assert.deepEqual(featureIpcOptions(unchecked, options), options);
  assert.deepEqual(featureIpcOptions(edit(unchecked, removeReportTerm, "keyword", "测距")), ["G01S17/00", "G05D", "G01B"]);
  assert.deepEqual(featureIpcOptions(resetReportTerms(selected)), original().ipcCodes);
});

test("在同一个列表里编辑或移除推荐 IPC 不会自动勾选，已删除的候选不重复出现", () => {
  const base = edit(original(), renameReportTerm, "keyword", "点云", "定位");
  const route = { ...base, ipcSuggestions: [{ keyword: "定位", codes: ["G01C", "G05D"] }] };
  const renamed = edit(route, renameReportTerm, "ipc", "G01C", "G01B");
  assert.deepEqual(featureIpcOptions(renamed), ["G01S17/00", "G01B", "G05D"]);
  assert.equal(reportFeatureFormula(renamed), reportFeatureFormula(base));
  assert.throws(() => renameReportTerm(renamed, "ipc", "G01B", "G05D"), /已存在/);
  const removed = edit(renamed, removeReportTerm, "ipc", "G05D");
  assert.deepEqual(removed.ipcSuggestions, [{ keyword: "定位", codes: [] }]);
  assert.deepEqual(featureIpcOptions(removed), ["G01S17/00", "G01B"]);
  const manual = edit(route, applyReportFormula, '"激光雷达" AND NOT "定位"');
  assert.deepEqual(manual.ipcSuggestions, []);
});

test("仅新增且未取消的词触发推荐，取消同义词不会触及独立组或显式添加的 IPC", () => {
  const base = original();
  assert.deepEqual(addedReportKeywords(base), []);
  let route = edit(base, addReportKeywords, "测距、点云，惯性导航；测距");
  route = edit(route, toggleReportExpansion, "激光雷达", "LiDAR");
  assert.deepEqual(addedReportKeywords(route), ["测距", "惯性导航", "LiDAR"]);
  route = edit(route, addReportIpc, "G01C21/16");
  route = edit(route, toggleReportExpansion, "激光雷达", "LiDAR");
  route = edit(route, removeReportTerm, "keyword", "测距");
  assert.deepEqual(addedReportKeywords(route), ["惯性导航"]);
  assert.equal(route.formula, '("激光雷达" AND "点云" AND "惯性导航") AND (G01S17/00 OR G01C21/16)');
  assert.deepEqual(base, original());
  assert.throws(() => addReportKeywords(route, "惯性导航"), /已存在/);
});

test("删除原词但保留 OR 组内其他词，重置能跨历史序列化恢复原组、分类号和模式", () => {
  const base = { ...original(), keywords: ["激光雷达", "LiDAR", "点云"], searchMode: "keywords_ipc",
    keywordGroups: [{ keywords: ["激光雷达", "LiDAR"], operator: "OR" }] };
  let route = edit(base, removeReportTerm, "keyword", "激光雷达");
  assert.equal(route.formula, '("LiDAR" AND "点云") AND (G01S17/00)');
  route = edit(route, removeReportTerm, "ipc", "g01s 17/00");
  assert.equal(route.searchMode, "keywords");
  assert.deepEqual(route.ipcCandidates, []);
  route = edit(route, applyReportFormula, '"测距" AND NOT "超声测距" AND G01S17/08');
  const saved = retrievalRouteSchema.parse(JSON.parse(JSON.stringify(route)));
  assert.deepEqual(addedReportKeywords(saved), ["测距"]);
  const restored = resetReportTerms(saved);
  assert.deepEqual(restored.keywords, base.keywords);
  assert.deepEqual(restored.ipcCodes, base.ipcCodes);
  assert.deepEqual(restored.ipcCandidates, base.ipcCandidates);
  assert.equal(restored.searchMode, "keywords_ipc");
  assert.equal(restored.formula, reportFeatureFormula(base));
  assert.equal(restored.formulaMode, undefined);
  assert.equal(restored.initialTerms, undefined);
  assert.deepEqual(addedReportKeywords(restored), []);
});

test("手动式删除完整词或分类号保留其他括号、NOT 和同名前缀", () => {
  const base = applyReportFormula(original(), '("雷达" OR "激光雷达") AND NOT "声呐" AND (G01S OR G01S17/08)');
  let route = edit(base, removeReportTerm, "keyword", "雷达");
  route = edit(route, removeReportTerm, "ipc", "G01S");
  const result = readReportFormula(route.formula);
  assert.deepEqual(result.keywords, ["激光雷达", "声呐"]);
  assert.deepEqual(result.ipcCodes, ["G01S17/08"]);
  assert.match(route.formula, /NOT "声呐"/);
  assert.equal(resetReportTerms(route).formula, base.formula);
});

test("同时移除多个关键词和 IPC 只提交一次，保留未选中的条件并可重置", () => {
  const base = applyReportFormula(original(), '("雷达" OR "激光雷达") AND "导航" AND NOT "声呐" AND (G01S OR G01S17/08 OR G01C)');
  const edited = edit(base, removeReportTerms, { keywords: ["雷达", "导航"], ipcCodes: ["G01S", "G01C"] });
  assert.deepEqual(edited.keywords, ["激光雷达", "声呐"]);
  assert.deepEqual(edited.ipcCodes, ["G01S17/08"]);
  assert.match(edited.formula, /"激光雷达".*NOT "声呐".*G01S17\/08/);
  assert.equal(resetReportTerms(edited).formula, base.formula);
  const cleared = edit(edited, removeReportTerms, { keywords: edited.keywords, ipcCodes: edited.ipcCodes });
  assert.equal(cleared.formula, "");
  assert.equal(cleared.keywordStatus, "needs_confirmation");
  assert.equal(resetReportTerms(cleared).formula, base.formula);
});

test("删除最后一项切换到仍有条件的模式，两类都清空后可重新补充", () => {
  const base = { ...original(), keywords: ["激光雷达"], searchMode: "keywords_ipc" };
  const ipc = edit(base, removeReportTerm, "keyword", "激光雷达");
  assert.equal(ipc.searchMode, "ipc");
  assert.equal(ipc.formula, "(G01S17/00)");
  const empty = edit(ipc, removeReportTerm, "ipc", "G01S17/00");
  assert.equal(empty.formula, "");
  assert.equal(empty.keywordStatus, "needs_confirmation");
  const keyword = edit(empty, addReportKeywords, "导航");
  assert.equal(keyword.formula, '("导航")');
  assert.equal(keyword.keywordStatus, "ready");
  assert.equal(resetReportTerms(keyword).formula, reportFeatureFormula(base));
});

test("仅 IPC 时删词也同步修改暂存的手动式，删除最后一个 IPC 能恢复手动式", () => {
  const base = applyReportFormula(original(), '("雷达" OR "激光雷达") AND NOT "声呐" AND G01S');
  let route = edit(base, setReportSearchMode, "ipc");
  route = edit(route, removeReportTerm, "keyword", "激光雷达");
  assert.equal(route.formula, "(G01S)");
  route = edit(route, removeReportTerm, "ipc", "G01S");
  assert.equal(route.formulaMode, "manual");
  assert.equal(route.searchMode, "keywords");
  assert.equal(route.formula, '("雷达" AND (NOT "声呐"))');
});
