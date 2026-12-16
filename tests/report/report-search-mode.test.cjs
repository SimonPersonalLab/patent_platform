require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { addReportIpc, toggleReportExpansion, reportFeatureFormula, reportSearchMode, setReportSearchMode, applyReportFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { confirmFeatureSearchPlan, featurePlanFormula } = require("../../src/modules/report/server/feature-search-plan.ts");
const { retrieveKeywordFeature } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
const { retrieveReportFeatures } = require("../../src/modules/report/server/feature-search.ts");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { ReportFeatureSearchEditor, isFeatureSearchReady } = require("../../src/modules/report/components/report-feature-search-editor.tsx");
const { getReportComparisonSummary } = require("../../src/modules/report/domain/comparison-summary.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const route = () => ({ id: "feature-F1", featureId: "F1", purpose: "SEMANTIC", label: "F1", keywords: ["温度传感器", "冷却模块"], keywordMatch: "all", ipcCodes: ["H01M"], semanticQuery: "温控机制" });
const plan = r => ({ mode: "feature-semantic", features: [{ id: "F1", text: "温度反馈控制机制", importance: "KEY", isInnovation: false, synonyms: [] }], routes: [r] });
const config = getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200" });

test("旧记录只保存结构化同义组时，预览、IPC 切换和实际检索均保留 OR，重新编辑后以新分组为准", async () => {
  const keywords = ["激光雷达", "LiDAR", "IMU"];
  const groups = [{ keywords: keywords.slice(0, 2), operator: "OR" }, { keywords: ["IMU"], operator: "AND" }];
  const old = { ...route(), keywords, ipcCodes: ["G01S"],
    keywordQuery: { fields: ["title"], terms: keywords, groups, operator: "all", ipcCodes: [] } };
  const expected = '(("激光雷达" OR "LiDAR") AND "IMU")';
  assert.equal(reportFeatureFormula(old), expected);
  const withIpc = setReportSearchMode(old, "keywords_ipc");
  assert.equal(withIpc.formula, expected + " AND (G01S)");
  assert.equal(setReportSearchMode(setReportSearchMode(old, "ipc"), "keywords").formula, expected);
  const confirmed = confirmFeatureSearchPlan(plan(old)).routes[0];
  assert.deepEqual(confirmed.keywordQuery.groups, groups);
  for (const [input, sizes] of [[confirmed, [2, 1]], [{ ...old, keywordGroups: [] }, [1, 1, 1]]]) {
    let query;
    await retrieveKeywordFeature(input, 20, { config, request: async (_path, body) => {
      query = body.query;
      return { hits: { hits: [] } };
    } });
    assert.deepEqual(query.bool.must[0].bool.must.map(group => group.bool.should.length), sizes);
  }
});

test("自动检索式默认不带IPC，切换两种方式保留候选并贯穿确认与复制", () => {
  const original = route();
  assert.equal(reportSearchMode(original), "keywords");
  assert.doesNotMatch(reportFeatureFormula(original), /H01M/);
  const withIpc = setReportSearchMode(original, "keywords_ipc");
  assert.match(withIpc.formula, /AND \(H01M\)/);
  const confirmed = confirmFeatureSearchPlan(plan(withIpc));
  assert.equal(confirmed.routes[0].searchMode, "keywords_ipc");
  assert.deepEqual(confirmed.routes[0].keywordQuery.ipcCodes, ["H01M"]);
  assert.match(featurePlanFormula(confirmed), /H01M/);
  const keywords = confirmFeatureSearchPlan(plan(setReportSearchMode(confirmed.routes[0], "keywords")));
  assert.deepEqual(keywords.routes[0].ipcCodes, ["H01M"]);
  assert.deepEqual(keywords.routes[0].keywordQuery.ipcCodes, []);
  assert.doesNotMatch(featurePlanFormula(keywords), /H01M/);
  const manuallyEdited = applyReportFormula(keywords.routes[0], '("温度检测" OR "温度反馈")');
  assert.deepEqual(manuallyEdited.ipcCodes, ["H01M"], "编辑关键词不会删除处于停用状态的IPC候选");
  assert.equal(manuallyEdited.searchMode, "keywords");
});

test("后台实际查询跟随检索方式，不把保留的IPC候选当作隐藏过滤条件", async () => {
  for (const mode of ["keywords", "keywords_ipc"]) {
    let query;
    await retrieveKeywordFeature(setReportSearchMode(route(), mode), 20, { config, request: async (_path, body) => { query = body.query; return { hits: { hits: [] } }; } });
    assert.match(JSON.stringify(query), /温度传感器/);
    assert.match(JSON.stringify(query), /description_text/);
    assert.equal(JSON.stringify(query).includes("H01M"), mode === "keywords_ipc");
  }
});

test("最终报告只显示已启用的 IPC，旧报告中保留的候选不进入 Word", async () => {
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const selected = setReportSearchMode({ ...route(), ipcCodes: ["B60L"] }, "keywords_ipc");
  const keywords = setReportSearchMode(route(), "keywords");
  const state = {
    disclosure: { inventionName: "温控机制" },
    strategy: { ipcCodes: ["H01M", "B60L", "F28D"] },
    retrievalPlan: plan(keywords),
    generatedFormula: featurePlanFormula(plan(keywords)),
  };
  const keywordReport = buildReportData(state);
  assert.deepEqual(keywordReport.ipcList, []);
  const word = new AdmZip(await generateReportDocumentFromTemplate(keywordReport)).readAsText("word/document.xml");
  assert.match(word.replace(/<[^>]+>/g, ""), /检索领域（IPC分类号）[：: ]*未使用/);
  assert.doesNotMatch(word, /H01M|B60L|F28D/);

  const mixedPlan = { ...plan(keywords), routes: [keywords, selected] };
  const mixed = buildReportData({ ...state, retrievalPlan: mixedPlan, generatedFormula: featurePlanFormula(mixedPlan) });
  assert.deepEqual(mixed.ipcList, [{ code: "B60L" }]);
  assert.doesNotMatch(mixed.generatedFormula, /H01M|F28D/);
  const legacy = buildReportData({ ...state, retrievalPlan: undefined, generatedFormula: 'TIAB=("H01M" OR 电池) AND IPC=(B60L OR G05D23/00)' });
  assert.deepEqual(legacy.ipcList, [{ code: "B60L" }, { code: "G05D23/00" }]);
});

test("手动表达式随IPC切换保留OR和NOT，保存手动IPC条件会同步切换方式", async () => {
  const manual = applyReportFormula(route(), '("温度传感器" OR "测温元件") AND NOT "水泵" AND H01M');
  assert.equal(manual.searchMode, "keywords_ipc");
  const keywordOnly = setReportSearchMode(manual, "keywords");
  assert.match(keywordOnly.formula, / OR /);
  assert.match(keywordOnly.formula, /NOT "水泵"/);
  assert.doesNotMatch(keywordOnly.formula, /H01M/);
  assert.deepEqual(keywordOnly.ipcCodes, ["H01M"]);
  assert.match(setReportSearchMode(keywordOnly, "keywords_ipc").formula, /AND \(H01M\)/);
  const confirmed = confirmFeatureSearchPlan(plan(keywordOnly));
  assert.deepEqual(confirmed.routes[0].ipcCodes, ["H01M"]);
  assert.match(setReportSearchMode(confirmed.routes[0], "keywords_ipc").formula, /AND \(H01M\)/);
  let query;
  await retrieveKeywordFeature(confirmed.routes[0], 20, { config, request: async (_path, body) => { query = body.query; return { hits: { hits: [] } }; } });
  assert.match(JSON.stringify(query), /must_not/);
  assert.doesNotMatch(JSON.stringify(query), /H01M/);
  assert.equal(reportSearchMode({ ...manual, searchMode: undefined }), "keywords_ipc", "历史手动检索式保留用户保存的IPC逻辑");
});

test("关键词加IPC模式没有分类号时提示补充，默认关键词模式仍可继续", () => {
  const empty = { ...route(), ipcCodes: [] };
  assert.equal(isFeatureSearchReady(plan(empty)), true);
  const combined = setReportSearchMode(empty, "keywords_ipc");
  assert.equal(isFeatureSearchReady(plan(combined)), false);
  assert.throws(() => confirmFeatureSearchPlan(plan(combined)), /至少一个IPC分类号/);
});

test("未来向量补充也不附加关键词模式中停用的IPC过滤", async () => {
  for (const mode of ["keywords", "keywords_ipc"]) {
    let codes;
    await retrieveReportFeatures({ retrievalPlan: plan(setReportSearchMode(route(), mode)) }, { mode: "hybrid", keyword: async () => ({ status: "ready", items: [] }), semantic: async (_text, ipc) => { codes = ipc; return { status: "ready", items: [] }; } });
    assert.deepEqual(codes, mode === "keywords_ipc" ? ["H01M"] : []);
  }
});

test("技术特征卡默认展开，展示 OR 分组与候选 IPC，关键词模式不自动带入 IPC", () => {
  const grouped = { ...route(), keywords: ["温度传感器", "测温元件", "冷却模块"], keywordGroups: [
    { keywords: ["温度传感器", "测温元件"], operator: "OR" }, { keywords: ["冷却模块"], operator: "AND" },
  ] };
  const render = route => renderToStaticMarkup(React.createElement(ReportFeatureSearchEditor, {
    plan: { ...plan(route), queryScope: "L1", targetStructure: { features: [{ id: "F1", hierarchyLevel: "L1", sourceStatus: "LOCATED" }] } },
    stage: "queries", onChange() {},
  }));
  const markup = render(grouped);
  assert.match(markup, /<details[^>]+id="feature-query-feature-F1"[^>]+open/);
  assert.match(markup, /温度反馈控制机制/);
  assert.match(markup, /温度传感器 OR 测温元件/);
  assert.match(markup, /<option value="keywords" selected="">关键词检索/);
  assert.match(markup, /关键词＋IPC 检索/);
  assert.match(markup, /IPC 中文释义/);
  assert.doesNotMatch(markup.match(/<textarea[^>]*>[\s\S]*?<\/textarea>/)[0], /H01M/);
  assert.match(render(setReportSearchMode(grouped, "keywords_ipc")), /IPC 中文释义/);
});

test("文献对比为 X 类提示范围内无差异，最终报告省略不同点", () => {
  const raw = { similarities: "双方均采用预测控制", differences: "比对范围内未见实质技术差异；公式为图片，无法逐字核对" };
  const input = { category: "X", comparisonSummary: raw, featureMappings: [] };
  assert.equal(getReportComparisonSummary(input).differences, "比对范围内未见实质技术差异");
  for (const category of ["Y", "A", "REVIEW_REQUIRED"]) assert.equal(getReportComparisonSummary({ ...input, category, candidateCategory: "X" }).differences, raw.differences);
  const data = buildReportData({ disclosure: { inventionName: "测试方案" }, classifications: [{ patent: { id: "D1", docNumber: "CN1A", title: "电机控制", applicant: "申请人", pubDate: "" }, classification: input }] });
  assert.equal(data.searchResults[0].differences, "");
  assert.equal(raw.differences, input.comparisonSummary.differences, "保留原始比对材料，修改类别后可恢复原文案");
});

test("仅 IPC 模式仅执行分类号检索，混合检索不再追加向量结果，恢复手改的关键词逻辑", async () => {
  const manual = applyReportFormula(route(), '("温度" OR "温差") AND NOT "水泵" AND (H01M OR B60L)');
  const only = setReportSearchMode(manual, "ipc");
  assert.equal(reportFeatureFormula(only), "(H01M OR B60L)");
  const confirmed = confirmFeatureSearchPlan(plan(only));
  assert.equal(isFeatureSearchReady(confirmed), true);
  assert.match(featurePlanFormula(confirmed), /H01M OR B60L/);
  assert.doesNotMatch(featurePlanFormula(confirmed), /水泵|温度/);
  assert.match(setReportSearchMode(confirmed.routes[0], "keywords").formula, /"温度" OR "温差".*NOT "水泵"/);
  let query, semanticCalls = 0;
  await retrieveReportFeatures({ retrievalPlan: confirmed }, { mode: "hybrid",
    keyword: (r, limit) => retrieveKeywordFeature(r, limit, { config, request: async (_path, body) => {
      query = body.query;
      return { hits: { hits: [] } };
    } }),
    semantic: async () => { semanticCalls++; return { status: "ready", items: [] }; },
  });
  assert.equal(semanticCalls, 0);
  assert.deepEqual(query.bool.should, [{ prefix: { ipc_codes: "H01M" } }, { prefix: { ipc_codes: "B60L" } }]);
  assert.equal(query.bool.minimum_should_match, 1);
  const noTerms = plan({ ...only, keywords: [] });
  assert.ok(isFeatureSearchReady(confirmFeatureSearchPlan(noTerms)));
  assert.equal(isFeatureSearchReady(plan({ ...only, ipcCodes: [] })), false);
  assert.throws(() => confirmFeatureSearchPlan(plan({ ...only, ipcCodes: [] })), /分类号/);
});

test("添加 IPC 规范化输入并同步检索式、候选和后台查询，拒绝无效、重复或超量输入", () => {
  const original = route();
  const added = addReportIpc(original, " h01m 10/613， B60L58/26、H01M10/613 ");
  assert.deepEqual(original.ipcCodes, ["H01M"]);
  assert.deepEqual(added.ipcCodes, ["H01M", "H01M10/613", "B60L58/26"]);
  assert.equal(added.searchMode, "keywords_ipc");
  assert.match(added.formula, /AND \(H01M OR H01M10\/613 OR B60L58\/26\)/);
  const confirmed = confirmFeatureSearchPlan(plan(added)).routes[0];
  assert.deepEqual(confirmed.keywordQuery.ipcCodes, added.ipcCodes);
  assert.equal(confirmed.ipcCandidates[1].validationStatus, "USER_ENTERED_UNVERIFIED");
  assert.throws(() => addReportIpc(original, "h01m"), /已存在/);
  assert.throws(() => addReportIpc(original, "B60L,NOT"), /格式/);
  assert.throws(() => addReportIpc(original, Array.from({ length: 10 }, (_, i) => "G01D" + (i + 1)).join(",")), /10/);
  const only = addReportIpc(setReportSearchMode(original, "ipc"), "B60L");
  assert.equal(only.formula, "(H01M OR B60L)");
});

test("拓展词只改变来源词组，到达上限仍能移除，并保留其他组及 IPC", () => {
  const original = setReportSearchMode({
    ...route(), keywords: ["温度传感器", "测温元件", "液冷板", "控制器", "温差", "流量", "水泵"],
    keywordGroups: [{ keywords: ["温度传感器", "测温元件"], operator: "OR" }],
  }, "keywords_ipc");
  const next = toggleReportExpansion(original, "水泵", "循环泵");
  assert.match(next.formula, /"温度传感器" OR "测温元件".*"水泵" OR "循环泵".*H01M/);
  assert.throws(() => toggleReportExpansion(next, "水泵", "增压泵"), /8/);
  assert.throws(() => toggleReportExpansion(next, "水泵", "测温元件"), /已存在/);
  const restored = toggleReportExpansion(next, "水泵", "循环泵");
  assert.deepEqual(restored.keywords, original.keywords);
  assert.equal(restored.formula, original.formula);
  assert.deepEqual(confirmFeatureSearchPlan(plan(restored)).routes[0].keywordQuery.terms, original.keywords);
});

test("手动检索式添加 IPC 和选中、取消拓展词保留原有布尔逻辑", () => {
  const manual = applyReportFormula(route(), '("水泵" OR "微型水泵") AND NOT "叶轮" AND H01M AND NOT G01D');
  const withCode = addReportIpc(manual, "B60L");
  assert.match(withCode.formula, /H01M OR B60L.*NOT G01D/);
  const expanded = toggleReportExpansion(withCode, "水泵", "循环泵");
  assert.match(expanded.formula, /\("水泵" OR "循环泵"\) OR "微型水泵".*NOT "叶轮"/);
  const restored = toggleReportExpansion(expanded, "水泵", "循环泵");
  assert.equal(restored.formula, withCode.formula);
  const updated = addReportIpc(expanded, "B60K");
  const removed = toggleReportExpansion(updated, "水泵", "循环泵");
  assert.doesNotMatch(removed.formula, /循环泵/);
  assert.match(removed.formula, /"水泵" OR "微型水泵".*NOT "叶轮".*H01M OR B60K.*B60L.*NOT G01D/);
});
