require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  formulaFieldRows, scopedTerm, updateFormulaScopes,
} = require("../../src/modules/patent-search/domain/keyword-scopes.ts");
const { readFormulaGroups } = require("../../src/modules/patent-search/domain/formula-groups.ts");
const { keywordFieldFormula } = require("../../src/modules/patent-search/domain/keyword-expression.ts");
const { lexicalQuery } = require("../../src/modules/patent-search/domain/query.ts");
const { retrievalPlanSchema } = require("../../src/modules/patent-search/contracts/retrieval.ts");
const {
  addReportKeywords, applyReportFormula, featurePlanFormula, rememberReportTerms, removeReportTerm,
  reportFeatureFormula, reportFormulaQuery, resetReportTerms, setReportKeywordScopes,
  setReportSearchMode, toggleReportExpansion,
} = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { singleRouteCombinations } = require("../../src/modules/report/domain/feature-combinations.ts");
const { confirmFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { confirmKeywordSearch, prepareKeywordSearch } = require("../../src/modules/report/server/keyword-search.ts");
const { retrieveKeywordFeature, searchKeywordFeaturePage } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
const { retrieveReportFeatures } = require("../../src/modules/report/server/feature-search.ts");
const { retrieveSemanticFeature } = require("../../src/modules/report/server/semantic-feature-retriever.ts");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { VectorReadinessCache } = require("../../src/modules/patent-search/server/search/vector.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");

const route = () => ({
  id: "feature-F1", featureId: "F1", purpose: "SEMANTIC", label: "特征1", keywordMatch: "all",
  keywords: ["电池", "电芯", "液冷", "监控"], ipcCodes: ["H01M"], searchMode: "keywords_ipc",
  keywordGroups: [{ keywords: ["电池", "电芯"], operator: "OR" }],
});
const plan = r => ({
  mode: "feature-semantic", features: [{ id: "F1", text: "电池液冷监控", importance: "KEY", isInnovation: false, synonyms: [] }],
  routes: [r],
});
const scopes = [
  { keyword: "电池", fields: ["TI"] }, { keyword: "电芯", fields: ["AB"] },
  { keyword: "液冷", fields: ["DESC", "CL"] },
];
const expected = '((TI="电池" OR AB="电芯") AND (CL="液冷" OR DESC="液冷") AND "监控") AND (H01M)';
const config = getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200", PATENT_EMBEDDING_MODEL: "test", PATENT_EMBEDDING_VERSION: "v1" });

test("逐词字段多选按 OR 执行，全文默认、同义组及 IPC 保持原意，翻页复用相同查询", async () => {
  const scoped = setReportKeywordScopes(route(), scopes);
  const confirmed = confirmFeatureSearchPlan(plan(scoped));
  assert.equal(confirmed.routes[0].formula, expected);
  assert.equal(confirmed.routes[0].keywordQuery, undefined);
  assert.deepEqual(formulaFieldRows(expected).map(item => item.fields), [["TI"], ["AB"], ["CL", "DESC"], []]);
  const requests = [];
  const request = async (_, body) => { requests.push(body); return { hits: { total: 0, hits: [] } }; };
  await retrieveKeywordFeature(confirmed.routes[0], 20, { config, request });
  await searchKeywordFeaturePage(confirmed, undefined, { config, request });
  const query = requests[0].query;
  assert.deepEqual(query, lexicalQuery({ formula: expected, searchScope: "all" }));
  assert.deepEqual(requests.at(-1).query.bool.should[0].bool.must[0].bool.should[0].bool.must[0], query);
  const [terms, ipc] = query.bool.must;
  const [words, full] = terms.bool.must;
  assert.deepEqual(words.bool.must.map(group => group.bool.should.map(q => q.multi_match.fields)),
    [[["title"], ["abstract"]], [["claims_text"], ["description_text"]]]);
  assert.deepEqual(full.multi_match.fields, ["title^4", "abstract^2", "claims_text^2", "description_text"]);
  assert.equal(ipc.prefix.ipc_codes, "H01M");
});

test("原分组只保存在历史查询时仍可重选字段，草稿、重置、仅 IPC 和删除不残留错误限定", () => {
  const { keywordGroups, ...original } = route();
  original.keywordQuery = { fields: ["title"], groups: keywordGroups, terms: original.keywords, operator: "all", ipcCodes: [] };
  const saved = rememberReportTerms(original, setReportKeywordScopes(original, scopes));
  const [restored] = retrievalPlanSchema.parse(JSON.parse(JSON.stringify(plan(saved)))).routes;
  assert.equal(reportFeatureFormula(restored), expected);
  const ipc = setReportSearchMode(restored, "ipc");
  assert.equal(ipc.formula, "(H01M)");
  assert.equal(setReportSearchMode(ipc, "keywords_ipc").formula, expected);
  assert.equal(resetReportTerms(restored).formula, reportFeatureFormula(original));
  assert.equal(resetReportTerms(restored).keywordScopes, undefined);
  const removed = removeReportTerm(restored, "keyword", "电池");
  assert.ok(!removed.keywordScopes.some(item => item.keyword === "电池"));
  assert.equal(setReportKeywordScopes(removed, []).formula, '("电芯" AND "液冷" AND "监控") AND (H01M)');
  assert.throws(() => retrievalPlanSchema.parse(plan({ ...original, keywordScopes: [{ keyword: "电池", fields: ["PA"] }] })));
});

test("扩展词继承限定且可独立改动，交叉组合与 Word 导出保留字段", async () => {
  const scoped = setReportKeywordScopes(route(), scopes);
  const added = toggleReportExpansion(scoped, "电池", "电源");
  assert.match(addReportKeywords(scoped, "储能设备", "电池").formula, /AND TI="储能设备"/);
  assert.match(addReportKeywords(scoped, "储能设备").formula, /AND "储能设备"/);
  assert.match(added.formula, /OR TI="电源"/);
  const changed = setReportKeywordScopes(added, [...scopes, { keyword: "电源", fields: ["AB", "TI"] }]);
  assert.match(changed.formula, /TI="电池" OR AB="电芯" OR TIAB="电源"/);
  assert.equal(toggleReportExpansion(changed, "电池", "电源").formula, expected);
  const combined = singleRouteCombinations(changed).combine(["0", "1"], "AND");
  assert.ok(combined.includes('TIAB="电源"') && combined.includes('DESC="液冷"') && combined.includes("H01M"));
  assert.doesNotMatch(combined, /监控/);
  const retrievalPlan = plan(changed);
  const generatedFormula = featurePlanFormula(retrievalPlan);
  const data = buildReportData({ retrievalPlan, generatedFormula, disclosure: { inventionName: "电池液冷" } });
  assert.equal(data.generatedFormula, generatedFormula);
  const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");
  const AdmZip = require("adm-zip");
  const word = new AdmZip(await generateReportDocumentFromTemplate(data)).readAsText("word/document.xml");
  assert.ok(word.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"').includes(generatedFormula));
});

test("用户输入 20 个关键词可分别定字段，保存和确认后的手动检索式使用同一范围", async () => {
  const words = Array.from({ length: 20 }, (_, i) => "关键词" + i);
  const { keywordPlan } = await prepareKeywordSearch(words, new AbortController().signal, async () => []);
  const updated = setReportKeywordScopes(keywordPlan.routes[0], words.map(keyword => ({ keyword, fields: ["CL", "AB"] })));
  const result = confirmKeywordSearch(keywordPlan, { strategy: { topic: "电池" }, retrievalPlan: plan(updated) });
  assert.equal(result.keywordPlan.routes[0].keywordScopes.length, 20);
  assert.equal(result.manualSearch.formula, "(" + updated.formula + ")");
  assert.equal(result.manualSearch.searchScope, "all");
});

test("手动式只改指定词，保留排除、异名字段、同名申请人和 IPC 的局部逻辑", () => {
  const formula = 'TI=(电机 OR 转子) AND NOT AB="电机" AND (CL=磁钢 OR H02K) AND PA="磁钢"';
  const rows = formulaFieldRows(formula);
  assert.deepEqual(rows.map(row => row.keyword), ["电机", "转子", "磁钢"]);
  assert.equal(updateFormulaScopes(formula, rows), formula);
  const changed = updateFormulaScopes(formula, rows.map(row => row.keyword === "磁钢" ? { ...row, fields: ["DESC"] } : row));
  assert.match(changed, /TI="电机" OR TI="转子"/);
  assert.match(changed, /NOT AB="电机"/);
  assert.match(changed, /\(DESC="磁钢" OR H02K\) AND PA="磁钢"/);
  const manual = applyReportFormula(route(), 'TI=电机 AND NOT AB=电机 AND (DESC=磁钢 OR H02K)');
  const expanded = toggleReportExpansion(manual, "电机", "马达");
  assert.match(expanded.formula, /TI="电机" OR TI="马达"/);
  assert.match(expanded.formula, /AB="电机" OR AB="马达"/);
  assert.doesNotMatch(expanded.formula, /TIAB/);
  assert.equal(scopedTerm("电池", ["AB", "CL", "TI", "DESC"]), '"电池"');
  assert.deepEqual(formulaFieldRows("电机 AND"), []);
});

test("检索工作台转换保留原有关键词、否定词范围和 IPC，字段编辑后仍能按组操作", () => {
  const expression = keywordFieldFormula({ keywords: [], keywordExpression: '(H01M OR "冷却 装置") AND NOT 油冷', ipcCodes: ["G01S"] });
  assert.deepEqual(formulaFieldRows(expression).map(item => item.keyword), ["H01M", "冷却 装置", "油冷"]);
  assert.match(expression, /TIAB="油冷"/);
  assert.match(expression, /AND \(G01S\)$/);
  const formula = '("电池") OR ("电芯") OR ("电机" AND H02K)';
  const edited = updateFormulaScopes(formula, [{ keyword: "电池", fields: ["TI"] }]);
  assert.equal(readFormulaGroups(edited).rows.length, 3);
});

test("混合模式在文本回查中核对完整检索式，局部 OR 下的 IPC 不充当全局过滤器", async () => {
  const manual = applyReportFormula(route(), 'TI="电池" AND (CL="液冷" OR H01M)');
  const retrievalPlan = confirmFeatureSearchPlan(plan(manual));
  let hydrated;
  const state = await retrieveReportFeatures({ retrievalPlan }, {
    mode: "hybrid", keyword: async () => ({ status: "ready", items: [] }),
    semantic: async (query, codes, limit, options) => {
      assert.deepEqual(codes, []);
      return retrieveSemanticFeature(query, codes, limit, {
        ...options, config, cache: new VectorReadinessCache(), embed: async () => [1, 2],
        request: async (path, body) => {
          if (path.endsWith("/_mapping")) return { patents_semantic: { mappings: { properties: { title_abstract_vector: { type: "knn_vector", dimension: 2 } } } } };
          if (body.size === 1) return { hits: { hits: [{}] } };
          if (body.query.knn) return { hits: { hits: ["1", "2"].map(patent_id => ({ _source: { patent_id, content_version: "v" } })) } };
          hydrated = body;
          return { hits: { hits: [] } };
        },
      });
    },
  });
  assert.deepEqual(state.retrievalWarnings, []);
  assert.deepEqual(hydrated.query.bool.filter, [reportFormulaQuery(manual.formula), { terms: { patent_id: ["1", "2"] } }]);
});
