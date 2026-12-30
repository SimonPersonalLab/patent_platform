require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { featureStrategy, explorationSources, filterResultSources } = require("../../src/modules/report/domain/result-sources.ts");
const { selectFeatureIpc, reportFeatureFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
const { explorePatents, roundMembership } = require("../../src/modules/patent-search/server/search/exploration.ts");
const { sharedSearch, featureUnits, featureExploration } = require("../../src/modules/patent-search/domain/search-units.ts");
const { explorationSnapshotSchema } = require("../../src/modules/patent-search/contracts/exploration.ts");
const { patentSearchStrategySchema } = require("../../src/modules/patent-search/contracts/agent.ts");

function plan() {
  const features = ["激光跟踪焊缝", "点云定位"].map((text, i) => ({ id: "F" + i, text }));
  const routes = features.map((f, i) => ({
    id: "r" + i, featureId: f.id, label: f.text, purpose: "SEMANTIC",
    keywords: [i ? "点云" : "焊缝"], ipcCodes: i ? ["G06T"] : ["B23K", "G01B"], searchMode: "keywords_ipc",
  }));
  return { mode: "feature-semantic", features, routes };
}
function mock(scores, matched = []) {
  const vectors = [], texts = [], embeddings = [];
  const config = { url: "local", timeoutMs: 2000, semanticIndex: "vec", textIndex: "text", vectorEnabled: true,
    vectorField: "v", embeddingVersion: "v1", vectorTopK: 100, readinessTtlMs: 0 };
  async function request(path, body) {
    if (path === "vec/_mapping") return { vec: { mappings: { properties: { v: { type: "knn_vector", dimension: 1 } } } } };
    if (path === "vec/_search" && !body.query.knn) return { hits: { hits: [{}] } };
    if (path === "vec/_search") {
      const params = body.query.knn.v;
      vectors.push(params);
      const values = typeof scores === "function" ? scores(params.vector[0]) : scores;
      return { hits: { hits: values.slice(0, params.k).map((_score, i) => ({
        _score, _source: { patent_id: "D" + i, content_version: "version" },
      })) } };
    }
    assert.equal(path, "text/_search");
    texts.push(body);
    const buckets = Object.fromEntries(Object.keys(body.aggs?.sources.filters.filters ?? {}).map(key => [key, { doc_count: 1 }]));
    return { hits: { total: { value: 1 }, hits: [{ _source: { patent_id: "D0" }, matched_queries: matched, sort: [1, "D0"] }] },
      aggregations: body.aggs ? { sources: { buckets } } : undefined };
  }
  return { config, request, vectors, texts, embeddings, embed: async text => [embeddings.push(text)] };
}

test("语义候选可为零、少于 100 或超过 500，窗口扩展只向量化一次", async () => {
  const query = featureStrategy({ ...plan(), routes: plan().routes.slice(0, 1) });
  for (const [scores, expected] of [[[0.5, 0.4], 0], [[0.92, 0.88, 0.7], 2], [Array(610).fill(0.84), 610]]) {
    const deps = mock(scores);
    const { searchResult, warnings } = await explorePatents(query, {}, undefined, deps);
    assert.equal(explorationSnapshotSchema.parse(searchResult.exploration).vectors.length, expected);
    assert.equal(deps.embeddings.length, 1);
    assert.deepEqual(deps.vectors.map(item => item.k), expected > 500 ? [64, 128, 256, 512, 1024] : [64]);
    assert.deepEqual(warnings, []);
  }
  const deps = mock(Array(300).fill(0.86));
  deps.config.semanticBudget = 128;
  const limited = await explorePatents(query, {}, undefined, deps);
  assert.ok(limited.searchResult.exploration.partial);
  assert.match(limited.warnings.join(""), /资源预算/);
});

test("OR 按特征分别向量化，IPC 不串组，重叠命中保留来源并可按单路翻页和轮次对比", async () => {
  const query = patentSearchStrategySchema.parse(featureStrategy(plan()));
  const ids = ["unit:0:keyword", "unit:1:semantic"];
  const deps = mock([0.9], ["lexical", "semantic", ...ids]);
  const { searchResult: first } = await explorePatents(query, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, plan().features.map(f => f.text));
  const scopes = deps.vectors.sort((a,b) => a.vector[0] - b.vector[0]).map(v => JSON.stringify(v.filter));
  assert.match(scopes[0], /B23K.*G01B/);
  assert.doesNotMatch(scopes[0], /G06T/);
  assert.match(scopes[1], /G06T/);
  assert.doesNotMatch(scopes[1], /B23K/);
  assert.deepEqual(first.items[0].retrievalRouteIds, ids);
  const routes = filterResultSources(explorationSources(query), { method: "semantic", routeId: "unit:1" }).map(s => s.id);
  assert.deepEqual(routes, ["unit:1:semantic"]);
  const saved = explorationSnapshotSchema.parse(first.exploration);
  await explorePatents(query, { routes, cursor: [2, "D2"] }, saved, deps);
  assert.equal(deps.embeddings.length, 2);
  const filter = JSON.stringify(deps.texts.at(-1).query.bool.filter);
  assert.match(filter, /G06T/);
  assert.doesNotMatch(filter, /G01B/);
  assert.deepEqual(deps.texts.at(-1).search_after, [2, "D2"]);
  assert.match(JSON.stringify(roundMembership(query, saved)), /content_version/);
});

test("AND 同时要求两组 IPC，按整体提问后在候选内核查每项，未覆盖的文献不会混入", async () => {
  const query = featureStrategy(plan(), "AND");
  const { featureHistoryFields } = require("../../src/modules/patent-search/domain/feature-history.ts");
  assert.equal(featureHistoryFields(plan(), [], "AND").formula, query.formula);
  assert.notEqual(featureHistoryFields(plan()).formula, query.formula);
  const deps = mock(i => i === 3 ? [0.9, 0.4] : [0.9, 0.86]);
  const { searchResult } = await explorePatents(query, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, ["激光跟踪焊缝\n点云定位", "激光跟踪焊缝", "点云定位"]);
  assert.match(JSON.stringify(deps.vectors[0].filter), /filter.*should.*B23K.*G01B.*G06T/);
  assert.match(JSON.stringify(deps.vectors[1].filter), /patent_id.*D0.*D1/);
  assert.deepEqual(searchResult.exploration.vectors.map(v => v.id), ["D0"]);
  assert.equal(new Set(explorationSources(query).map(s => s.formulaId)).size, 1);
});

test("勾选的 IPC 才进入原式，取消全部恢复全库，纯分类或公开号不做语义扩展", () => {
  const route = { ...plan().routes[0], searchMode: "keywords" };
  const active = selectFeatureIpc(route, "G01B", true);
  assert.match(reportFeatureFormula(active), /G01B/);
  assert.doesNotMatch(reportFeatureFormula(active), /B23K/);
  assert.deepEqual(active.inactiveIpc, ["B23K"]);
  assert.doesNotMatch(reportFeatureFormula(selectFeatureIpc(active, "G01B", false)), /G01B|B23K/);
  const base = { keywords: [], ipcCodes: [], formula: "B23K" };
  assert.equal(sharedSearch(base).exploration.mode, "formula");
  assert.equal(sharedSearch({ ...base, formula: undefined, docNumber: "CN123456789A" }).exploration, undefined);
  assert.equal(featureUnits("其他", featureStrategy(plan()).formulaLabels).length, 0);
});

const solution = "通过点云识别焊缝位置，并控制焊枪随工件移动调整轨迹。";
test("删除特征只影响语义召回，AND、OR 及手动改式后均不再向量化该特征", async () => {
  for (const connector of ["AND", "OR"]) {
    const initial = featureStrategy(plan(), connector);
    initial.formulaLabels.features[0].vectorText = null;
    const query = sharedSearch(patentSearchStrategySchema.parse(initial));
    assert.equal(query.exploration.semanticText, "点云定位");
    assert.equal(query.formula, initial.formula);
    const sources = explorationSources(query);
    assert.deepEqual(sources.filter(s => s.method === "semantic").map(s => s.label), ["F1"]);
    assert.ok(sources.some(s => s.method === "formula" && s.formula.includes("焊缝")));
    for (const formula of [query.formula, "校准 AND G01C", undefined]) {
      const deps = mock([0.94]);
      const current = patentSearchStrategySchema.parse({ ...query, formula,
        exploration: { ...query.exploration, retainFeatures: true, mode: formula ? "hybrid" : "semantic" } });
      await explorePatents(current, {}, undefined, deps);
      assert.deepEqual(deps.embeddings, ["点云定位"]);
      const scope = JSON.stringify(deps.vectors[0].filter ?? {});
      if (formula === query.formula) {
        assert.match(scope, /G06T/);
        if (connector === "AND") assert.match(scope, /B23K/);
        else assert.doesNotMatch(scope, /B23K/);
      } else if (formula) assert.match(scope, /G01C/);
      else assert.doesNotMatch(scope, /G06T|B23K/);
    }
  }
});

test("清空全部特征后可只查检索式，或仅向量化新输入的文字", async () => {
  const custom = "基于双目相机对工件姿态进行校准";
  for (const connector of ["AND", "OR"]) {
    const initial = featureStrategy(plan(), connector);
    for (const item of initial.formulaLabels.features) item.vectorText = null;
    for (const mode of ["formula", "hybrid", "semantic"]) {
      const semanticText = mode === "formula" ? "" : custom;
      const query = sharedSearch(patentSearchStrategySchema.parse({ ...initial,
        formula: mode === "semantic" ? undefined : initial.formula,
        exploration: { ...initial.exploration, semanticText, mode, retainFeatures: true } }));
      const deps = mock([0.94]);
      const { searchResult } = await explorePatents(query, {}, undefined, deps);
      assert.equal(query.exploration.semanticText, semanticText);
      assert.deepEqual(deps.embeddings, semanticText ? [custom] : []);
      assert.equal(explorationSources(query).filter(s => s.method === "semantic").length, semanticText ? 1 : 0);
      if (mode === "hybrid") assert.equal(searchResult.exploration.counts.custom.semantic, 1);
    }
  }
});

test("编辑向量文字时保留所选特征的名称、IPC 和简式，生成的查询不追加整体方案", async () => {
  for (const connector of ["AND", "OR"]) {
    const initial = featureStrategy(plan(), connector);
    initial.formulaLabels.features[0].vectorText = "光学跟踪接口";
    initial.exploration = featureExploration(initial.formulaLabels, solution);
    const query = sharedSearch(patentSearchStrategySchema.parse(initial));
    assert.equal(query.exploration.semanticText, "光学跟踪接口\n点云定位");
    assert.equal(query.formula, initial.formula);
    assert.ok(explorationSources(query)[0].title.includes("激光跟踪焊缝"));
    assert.ok(!explorationSources(query).some(source => source.id === "solution:semantic"));
    const deps = mock([0.95]);
    await explorePatents(query, {}, undefined, deps);
    const expected = ["光学跟踪接口", "点云定位"];
    if (connector === "AND") expected.unshift(expected.join("\n"));
    assert.deepEqual(deps.embeddings, expected);
    assert.match(JSON.stringify(deps.vectors[0].filter), /B23K.*G01B/);
    const vectorsOnly = mock([0.95]);
    const semantic = patentSearchStrategySchema.parse({ ...query, formula: undefined,
      exploration: { ...query.exploration, retainFeatures: true, mode: "semantic" } });
    await explorePatents(semantic, {}, undefined, vectorsOnly);
    assert.deepEqual(vectorsOnly.embeddings, expected);
    assert.ok(explorationSources(semantic).every(source => source.method === "semantic"));
    assert.doesNotMatch(JSON.stringify(vectorsOnly.vectors), /B23K|G01B|G06T/);
  }
});

test("旧记录的整体方案与逐特征独立召回，合并命中、来源筛选和历史比较均使用同一轮快照", async () => {
  const query = patentSearchStrategySchema.parse(featureStrategy(plan(), "OR", solution));
  const deps = mock([0.91], ["semantic", "lexical", "unit:0:keyword", "solution:semantic"]);
  const { searchResult } = await explorePatents(query, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, [...plan().features.map(f => f.text), solution]);
  assert.match(JSON.stringify(deps.vectors[2].filter), /B23K.*G01B.*G06T/);
  assert.deepEqual(searchResult.items.map(i => i.retrievalRouteIds), [["unit:0:keyword", "solution:semantic"]]);
  const saved = explorationSnapshotSchema.parse(searchResult.exploration);
  assert.equal(saved.counts.solution.semantic, 1);
  const sources = filterResultSources(explorationSources(query), { routeId: "solution" });
  assert.deepEqual(sources.map(s => s.id), ["solution:semantic"]);
  assert.equal(sources[0].label, "整体技术方案");
  assert.equal(JSON.stringify(sources).includes(solution), false);
  await explorePatents(query, { cursor: [0.8, "D1"], routes: [sources[0].id] }, saved, deps);
  assert.equal(deps.embeddings.length, 3);
  assert.match(JSON.stringify(deps.texts[1].query.bool.filter), /content_version/);
  const onlySolution = { ...saved, vectors: [{ id: "wholeDoc", version: "1", unit: 2 }] };
  assert.match(JSON.stringify(roundMembership(query, onlySolution)), /wholeDoc/);
  query.exploration.includeSolution = false;
  assert.equal(explorationSources(query).length, 4);
  const disabled = mock([0.91]);
  await explorePatents(query, {}, undefined, disabled);
  assert.equal(disabled.embeddings.length, 2);
});

test("手改检索式保留特征语义，原检索式不再参与召回，所有语义路线遵守新式和排除项", async () => {
  const initial = featureStrategy(plan(), "OR", solution);
  const query = sharedSearch(patentSearchStrategySchema.parse({ ...initial, formula: "标定 AND H01M AND NOT 绝缘",
    exploration: { ...initial.exploration, retainFeatures: true } }));
  const deps = mock([0.92], ["lexical", "semantic", "unit:1:semantic", "solution:semantic"]);
  const { searchResult } = await explorePatents(query, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, ["激光跟踪焊缝", "点云定位", solution]);
  for (const v of deps.vectors) {
    assert.match(JSON.stringify(v.filter), /H01M/);
    assert.doesNotMatch(JSON.stringify(v.filter), /G01B|G06T|B23K/);
  }
  const statement = JSON.stringify(deps.texts[0].query);
  assert.match(statement, /标定/);
  assert.match(statement, /must_not.*绝缘/);
  assert.doesNotMatch(statement, /焊缝|点云|G01B|G06T|B23K/);
  assert.deepEqual(explorationSources(query).map(s => s.id), ["manual:keyword", "unit:0:semantic", "unit:1:semantic", "solution:semantic"]);
  assert.deepEqual(searchResult.items[0].retrievalRouteIds.sort(), ["manual:keyword", "solution:semantic", "unit:1:semantic"]);
  const membership = JSON.stringify(roundMembership(query, searchResult.exploration));
  assert.match(membership, /标定.*H01M.*绝缘/);
  assert.doesNotMatch(membership, /焊缝|点云|G01B|G06T|B23K/);
  const page = mock([]);
  await explorePatents(query, { routes: ["unit:1:semantic"] }, searchResult.exploration, page);
  assert.equal(page.embeddings.length, 0);
  assert.match(JSON.stringify(page.texts[0].query.bool.filter), /D0.*H01M.*绝缘/);
});

test("显式仅检索式经过两次归一化仍无向量召回，历史比较也忽略向量", async () => {
  const query = featureStrategy(plan(), "AND", solution);
  query.exploration.mode = "formula";
  const strict = sharedSearch(sharedSearch(patentSearchStrategySchema.parse(query)));
  const deps = mock([0.95], ["lexical", "unit:0:keyword"]);
  const { searchResult } = await explorePatents(strict, {}, undefined, deps);
  assert.equal(strict.exploration.mode, "formula");
  assert.equal(searchResult.exploration.status, "skipped");
  assert.deepEqual(deps.embeddings, []);
  assert.deepEqual(deps.vectors, []);
  assert.deepEqual(explorationSources(strict).map(item => item.id), ["unit:0:keyword"]);
  assert.doesNotMatch(JSON.stringify(roundMembership(strict, { vectors: [{ id: "forged", version: "1" }] })), /forged/);
  assert.doesNotMatch(JSON.stringify(deps.texts[0].query), /content_version/);
});

test("推荐 IPC 优先匹配只给对应特征的命中加分，纯 IPC 与手写 IPC 保留硬限定", async () => {
  const { setFeatureIpcPolicy, applyReportFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const { featureInputPlan, editedFeatureInput } = require("../../src/modules/report/domain/feature-input.ts");
  const data = plan();
  data.routes[0] = setFeatureIpcPolicy(data.routes[0], "prefer");
  const query = patentSearchStrategySchema.parse(featureStrategy(data, "OR", solution));
  assert.doesNotMatch(query.formula, /B23K|G01B/);
  assert.deepEqual(query.formulaLabels.features[0].preferredIpc, ["B23K", "G01B"]);
  const restored = featureInputPlan(query.formulaLabels);
  assert.deepEqual(editedFeatureInput(restored, query.formulaLabels).formulaLabels.features[0].preferredIpc, ["B23K", "G01B"]);
  const deps = mock([0.9]);
  const { searchResult } = await explorePatents(query, {}, undefined, deps);
  const bool = deps.texts[0].query.bool;
  assert.doesNotMatch(JSON.stringify(bool.must), /B23K|G01B/);
  assert.match(JSON.stringify(bool.should), /constant_score.*焊缝.*B23K.*G01B/);
  assert.doesNotMatch(JSON.stringify(bool.should), /G06T/);
  assert.doesNotMatch(JSON.stringify(deps.vectors), /B23K|G01B/);
  assert.doesNotMatch(JSON.stringify(roundMembership(query, searchResult.exploration)), /B23K|G01B/);
  assert.match(reportFeatureFormula({ ...data.routes[0], searchMode: "ipc" }), /B23K/);
  assert.throws(() => setFeatureIpcPolicy(applyReportFormula(data.routes[0], "焊缝 AND B23K"), "prefer"), /手写/);
});

test("有 IPC 默认三式，无 IPC 仅关键词。勾选项、同义组、字段和组合关系分别保存", () => {
  const { configureModes, withFormulaDefaults, reportFormulaSet, rememberReportTerms, resetReportTerms } =
    require("../../src/modules/report/domain/report-keyword-formula.ts");
  const { formulaEntries } = require("../../src/modules/patent-search/domain/formula-set.ts");
  const data = plan();
  data.routes[1].ipcCodes = [];
  const [a, b] = withFormulaDefaults(data).routes;
  assert.deepEqual(a.searchModes, ["keywords", "keywords_ipc", "ipc"]);
  assert.deepEqual(b.searchModes, ["keywords"]);
  const route = configureModes({ ...a, keywords: ["焊缝", "接缝", "跟踪", "激光"],
    keywordGroups: [{ keywords: ["焊缝", "接缝"], operator: "OR" }], inactiveKeywords: ["跟踪"],
    keywordScopes: [{ keyword: "激光", fields: ["TI"] }] });
  const entries = formulaEntries(reportFormulaSet(route));
  assert.deepEqual(entries.map(e => e.formula), [
    '(("焊缝" OR "接缝") AND TI="激光")',
    '(("焊缝" OR "接缝") AND TI="激光") AND (B23K OR G01B)',
    '(B23K OR G01B)',
  ]);
  assert.equal(reportFeatureFormula(configureModes(route, ["keywords_ipc"])), entries[1].formula);
  assert.match(reportFeatureFormula(configureModes({ ...route, groupConnector: "OR" }, ["keywords"])), / OR TI=/);
  const only = configureModes(route, ["ipc"]);
  assert.deepEqual(withFormulaDefaults({ routes: [only] }).routes[0].searchModes, ["ipc"]);
  assert.equal(reportFeatureFormula(only), entries[2].formula);
  const restored = resetReportTerms(JSON.parse(JSON.stringify(rememberReportTerms(route, only))));
  assert.deepEqual(reportFormulaSet(restored), reportFormulaSet(route));
  assert.deepEqual(configureModes({ ...only, ipcCodes: [] }).searchModes, ["keywords"]);
  const manual = { ...route, formulaMode: "manual", formula: "焊缝 NOT 激光" };
  assert.equal(reportFeatureFormula(manual), manual.formula);
  assert.equal(reportFormulaSet(manual), undefined);
});

test("按原式独立标记三种来源，每特征只向量化一次。混合筛选的特征和类型必须同时对应", async () => {
  const { withFormulaDefaults } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const { matchesResultSources } = require("../../src/modules/report/domain/result-sources.ts");
  const data = plan();
  data.routes[1].ipcCodes = [];
  const strategy = patentSearchStrategySchema.parse(featureStrategy(withFormulaDefaults(data)));
  const sources = explorationSources(strategy);
  const selected = filter => filterResultSources(sources, filter).map(source => source.id);
  assert.deepEqual(selected({ method: "formula", routeId: "unit:0" }), ["unit:0:keywords", "unit:0:keywords_ipc", "unit:0:ipc"]);
  assert.deepEqual(selected({ method: "formula", routeId: "unit:1" }), ["unit:1:keywords"]);
  const mixed = filterResultSources(sources, { method: "both" });
  assert.equal(matchesResultSources(mixed, ["unit:0:semantic", "unit:1:keywords"], true), false);
  assert.equal(matchesResultSources(mixed, ["unit:0:semantic", "unit:0:ipc"], true), true);
  const ids = ["unit:0:keywords", "unit:0:keywords_ipc", "unit:0:ipc", "unit:0:semantic"];
  const deps = mock([0.9], ["lexical", "semantic", ...ids]);
  const { searchResult } = await explorePatents(strategy, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, data.features.map(f => f.text));
  assert.deepEqual(searchResult.items[0].retrievalRouteIds, ids);
  const main = deps.texts[0];
  const buckets = main.aggs.sources.filters.filters;
  assert.equal(buckets["type:all:keywords"].bool.should.length, 2);
  assert.equal(buckets["type:all:ipc"].bool.should.length, 1);
  assert.deepEqual(buckets["type:all:keywords"].bool.should, [buckets["type:unit:0:keywords"], buckets["type:unit:1:keywords"]]);
  assert.deepEqual(buckets["paired:all:ipc"].bool.should, [buckets["paired:unit:0:ipc"]]);
  for (const id of ids) assert.ok(JSON.stringify(main.query).includes('"_name":"' + id + '"'));
  const snap = explorationSnapshotSchema.parse({ ...searchResult.exploration,
    vectors: [{ unit: 0, id: "A", version: "v" }, { unit: 1, id: "B", version: "v" }] });
  const { resultSourceCounts } = require("../../src/modules/report/domain/result-sources.ts");
  const counts = resultSourceCounts(sources, snap, 1, searchResult.items);
  assert.equal(counts.count({ formulaType: "keywords" }), 1, "跨特征重复命中不能相加");
  assert.equal(counts.count({ method: "both", routeId: "unit:0", formulaType: "ipc" }), 1);
  const page = async (filter, channel = "both") => {
    await explorePatents(strategy, { channel, routes: filter && selected(filter), cursor: [2, "D2"] }, snap, deps);
    const body = deps.texts.at(-1);
    assert.equal(body.aggs, undefined, "分页复用整轮统计");
    assert.deepEqual(body.search_after, [2, "D2"]);
    return body.query.bool.filter.at(-1).bool.should;
  };
  const pairs = await page();
  assert.equal(pairs.length, 2);
  assert.match(JSON.stringify(pairs[0]), /焊缝.*"A"/);
  assert.doesNotMatch(JSON.stringify(pairs[0]), /点云|"B"/);
  assert.match(JSON.stringify(pairs[1]), /点云.*"B"/);
  assert.doesNotMatch(JSON.stringify(pairs[1]), /焊缝|"A"/);
  const joint = await page({ method: "both", formulaType: "keywords_ipc" });
  assert.equal(joint.length, 1);
  assert.match(JSON.stringify(joint), /焊缝.*B23K.*"A"/);
  assert.doesNotMatch(JSON.stringify(joint), /点云|"B"/);
  const ipc = await page({ method: "formula", formulaType: "ipc" }, "all");
  assert.match(JSON.stringify(ipc), /B23K/);
  assert.doesNotMatch(JSON.stringify(ipc), /焊缝|点云|patent_id/);
  assert.equal(deps.embeddings.length, 2);
});

test("AND 组合保留各自类型。删除一个语义输入后，不再为被删特征计算混合命中", async () => {
  const { withFormulaDefaults } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const strategy = featureStrategy(withFormulaDefaults(plan()), "AND");
  strategy.formulaLabels.features[0].vectorText = null;
  const sources = explorationSources(strategy);
  assert.deepEqual(filterResultSources(sources, { method: "both", formulaType: "ipc" }).map(s => s.id), ["unit:1:ipc"]);
  assert.equal(sources.filter(s => s.method === "semantic").length, 1);
  const deps = mock([0.9], ["lexical", "unit:0:ipc", "unit:1:keywords", "semantic", "unit:1:semantic"]);
  const { searchResult } = await explorePatents(strategy, {}, undefined, deps);
  assert.deepEqual(deps.embeddings, [plan().features[1].text]);
  assert.deepEqual(searchResult.items[0].retrievalRouteIds, ["unit:0:ipc", "unit:1:keywords", "unit:1:semantic"]);
  await explorePatents(strategy, { channel: "both", routes: ["unit:0:ipc"] }, searchResult.exploration, deps);
  assert.match(JSON.stringify(deps.texts.at(-1).query.bool.filter), /match_none/);
});

test("检索式分支随原式保存，拒绝缺项、重复类型或错误字段，手改原式不沿用旧命中类型", () => {
  const { withFormulaDefaults } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const strategy = featureStrategy(withFormulaDefaults(plan()));
  for (const invalid of [{ modes: [] }, { modes: ["keywords", "keywords"] }, { keyword: "" }, { ipcCodes: [] },
    { keyword: "(IPC=B23K)" }, { keyword: "焊缝 OR 点云" }]) {
    const modified = structuredClone(strategy);
    Object.assign(modified.formulaLabels.features[0].formulaSet, invalid);
    assert.equal(patentSearchStrategySchema.safeParse(modified).success, false);
  }
  const detached = { ...strategy, formula: "手动式", exploration: { ...strategy.exploration, retainFeatures: true } };
  const sources = explorationSources(detached);
  assert.deepEqual(sources.map(source => source.id), ["manual:keyword", "unit:0:semantic", "unit:1:semantic"]);
  assert.deepEqual(filterResultSources(sources, { method: "both" }), []);
});
