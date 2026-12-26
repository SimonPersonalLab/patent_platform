require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareFeatureSearchPlan: prepareWithIpcRaw, prepareFeatureExtractionPlan: extractPlan, generateFeatureSearchPlan, confirmFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const { extractDisclosureFeatures: extractFeatures } = require("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
// 既有用例只验证层级构建及后续流程；技术单元识别由专门的两阶段用例验证。
const withoutInventory = generate => (prompt, schema) => prompt.startsWith("第一阶段：") ? Promise.resolve({ units: [] }) : generate(prompt, schema);
const prepareWithIpc = (disclosure, generate, ipc) => prepareWithIpcRaw(disclosure, withoutInventory(generate), ipc);
const prepareFeatureExtractionPlan = (disclosure, generate) => extractPlan(disclosure, withoutInventory(generate));
const extractDisclosureFeatures = (disclosure, generate) => extractFeatures(disclosure, withoutInventory(generate));
// 历史多层计划由存储读取，不能再通过新的一级专用模型契约生成。
async function historicalPlan(records) {
  const plan = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: records.map(record => ({ ...record, hierarchyLevel: "L1", parentIndex: undefined })) }));
  plan.targetStructure.features = plan.targetStructure.features.map((row, index) => {
    const record = records[index], validParent = record.parentIndex && records[record.parentIndex - 1]?.hierarchyLevel === "L1";
    return { ...row, hierarchyLevel: record.hierarchyLevel === "L2" && !validParent ? "UNKNOWN" : record.hierarchyLevel,
      parentFeatureId: validParent ? `F${record.parentIndex}` : undefined };
  });
  return plan;
}
const prepareFeatureSearchPlan = (disclosure, generate) => prepareWithIpc(disclosure, withoutInventory(generate), async () => new Map());
const { retrieveReportFeatures, rankReportFeatureCandidates } = require("../../src/modules/report/server/feature-search.ts");
const { retrieveSemanticFeature } = require("../../src/modules/report/server/semantic-feature-retriever.ts");
const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
const { VectorReadinessCache } = require("../../src/modules/patent-search/server/search/vector.ts");
const { buildPatentSearchFormula } = require("../../src/modules/patent-search/domain/formula-builder.ts");
const { recommendFeatureIpc } = require("../../src/modules/report/server/feature-ipc.ts");

const disclosure = { inventionName: "电池包", technicalField: "电池", technicalSolution: "电池包设置液冷板，液冷板连接冷却管路。温度传感器设置于电池单体表面。", protectionPoints: "温度传感器设置于电池单体表面。", backgroundTechnology: "不要提取的背景词", beneficialEffects: "不要提取的效果词", technicalProblem: "", keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 100 };
const features = [{ id: "F1", text: "电池包设置液冷板，液冷板连接冷却管路。", importance: "KEY", isInnovation: false, synonyms: [] }, { id: "F2", text: "温度传感器设置于电池单体表面。", importance: "KEY", isInnovation: false, synonyms: [] }];
const plan = () => ({ mode: "feature-semantic", features, routes: features.map((feature, index) => ({ id: `feature-${feature.id}`, featureId: feature.id, purpose: "SEMANTIC", label: feature.id, keywords: index ? ["温度传感器", "电池单体"] : ["液冷板", "冷却管路"], keywordMatch: "any", ipcCodes: [], semanticQuery: feature.text, formula: buildPatentSearchFormula(index ? ["温度传感器", "电池单体"] : ["液冷板", "冷却管路"]) })) });
const state = () => ({ reportId: "1", status: "active", disclosure, retrievalPlan: plan() });
const patent = (id, docNumber = `CN${id}A`) => ({ id, docNumber, kind: "A", title: `专利${id}`, abstract: "液冷板和电池温度传感器", appDate: "", pubDate: "", applicant: "", ipcCodes: [] });
const promptData = prompt => JSON.parse(prompt.split("数据：").at(-1));
const oneFeatureId = prompt => promptData(prompt)[0].id;
const oneKeyword = (prompt, schema, records) => schema.parse({ features: records.filter(item => item.id === oneFeatureId(prompt)) });

test("完整技术概念不自动拆分或引入扩展词", async () => {
  const text = "车底隐患预警输出与数据留存";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (_prompt, schema) => schema.parse({ features: [{
    id: "F1", keywords: ["车底隐患预警输出", "数据留存"],
    decompositions: [{ sourceTerm: "车底隐患预警输出", terms: ["车底", "隐患", "预警"] }],
    expansions: [{ sourceTerm: "数据留存", term: "历史数据存储", relation: "SYNONYM" }],
  }] }), async () => new Map());
  const route = result.routes[0];
  assert.deepEqual(route.keywords, ["车底隐患预警输出", "数据留存"]);
  assert.deepEqual(route.keywordGroups, [{ keywords: ["车底隐患预警输出"], operator: "AND" }, { keywords: ["数据留存"], operator: "AND" }]);
  assert.match(route.formula, /车底隐患预警输出.*AND.*数据留存/);
  assert.doesNotMatch(route.formula, /历史数据存储|OR/);
  assert.equal(route.keywordCandidates[0].term, "历史数据存储");
  assert.deepEqual(confirmFeatureSearchPlan(result).routes[0].keywordQuery.groups, route.keywordGroups);
});

test("原文明示的替代项和模型识别的近义表达组内OR，独立条件组间AND", async () => {
  const text = "充电控制器采用电容器件或者高速锂电池储能，并对固定电压（恒定电压）进行检测。";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => {
    assert.match(prompt, /同义词或近义词，放入同一OR组/);
    return schema.parse({ features: [{
      id: "F1", keywords: ["充电控制器", "电容器件", "高速锂电池", "固定电压", "恒定电压"],
      keywordGroups: [{ keywords: ["固定电压", "恒定电压", "原文没有的稳压电源"], operator: "OR" }],
    }] });
  }, async () => new Map());
  const route = confirmFeatureSearchPlan(result).routes[0];
  assert.equal(route.formula, '("充电控制器" AND ("电容器件" OR "高速锂电池") AND ("固定电压" OR "恒定电压"))');
  assert.deepEqual(route.keywordQuery.groups.map(group => group.operator), ["AND", "OR", "OR"]);
  const { retrieveKeywordFeature } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
  await retrieveKeywordFeature(route, 20, { config: getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200" }),
    request: async (_path, { query }) => {
      const groups = query.bool.must[0].bool.must;
      assert.deepEqual(groups.map(group => group.bool.should.length), [1, 2, 2]);
      assert.ok(groups.every(group => group.bool.minimum_should_match === 1));
      return { hits: { hits: [] } };
    } });
});

test("长术语组成词仅作为相关候选，确认加入后才扩大检索范围", async () => {
  const text = "哨兵模式下的感知设备启动控制与多传感器融合检测";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => {
    assert.match(prompt, /长名词处理必须遵循以下顺序/);
    return schema.parse({ features: [{ id: "F1", keywords: ["哨兵模式", "感知设备启动控制", "感知设备", "启动控制", "多传感器融合检测"], expansions: [
      { sourceTerm: "感知设备启动控制", term: "感知设备", relation: "SYNONYM" },
      { sourceTerm: "感知设备启动控制", term: "设备", relation: "BROADER" },
    ] }] });
  }, async () => new Map());
  const route = result.routes[0];
  assert.deepEqual(route.keywords, ["哨兵模式", "感知设备启动控制", "多传感器融合检测"]);
  assert.deepEqual(route.keywordCandidates, [
    { sourceTerm: "感知设备启动控制", term: "感知设备", relation: "RELATED" },
    { sourceTerm: "感知设备启动控制", term: "启动控制", relation: "RELATED" },
  ]);
  assert.doesNotMatch(route.formula, /OR|"感知设备"|"启动控制"|"设备"/);
  const { addKeywordExpansion } = require("../../src/modules/patent-search/domain/formula-builder.ts");
  const selected = [...route.keywords, "感知设备", "启动控制"];
  let groups = addKeywordExpansion(selected, route.keywordGroups, "感知设备启动控制", "感知设备");
  groups = addKeywordExpansion(selected, groups, "感知设备启动控制", "启动控制");
  const expanded = buildPatentSearchFormula(selected, [], groups);
  assert.match(expanded, /"感知设备启动控制" OR "感知设备" OR "启动控制"/);
  assert.match(expanded, /AND \("多传感器融合检测"\)/);
});

test("第一步服务独立提取特征和原文，不请求关键词或 IPC", async () => {
  const prompts = [];
  const result = await extractDisclosureFeatures(disclosure, async (prompt, schema) => {
    prompts.push(prompt);
    return schema.parse({ features: [{ text: "液冷板连接冷却管路", references: [{ sourceId: "PARSED-SOLUTION", quote: "液冷板连接冷却管路" }] }] });
  });
  assert.equal(prompts.length, 1);
  assert.equal(result.features[0].id, "F1");
  assert.equal(result.targetStructure.features[0].citations[0].quote, "液冷板连接冷却管路");
  assert.equal(result.targetStructure.features[0].reviewStatus, "PENDING");
  assert.equal(result.routes, undefined);
});

test("历史一级二级特征读取后保存父级，不明确的二级特征留待核对", async () => {
  const initial = await historicalPlan([
      { text: "电池温度控制机制", hierarchyLevel: "L1" },
      { text: "温度传感器检测电池温度", hierarchyLevel: "L2", parentIndex: 1 },
      { text: "水泵流量调节", hierarchyLevel: "L2", parentIndex: 2 },
    ]);
  assert.equal(initial.targetStructure.features[0].hierarchyLevel, "L1");
  assert.equal(initial.targetStructure.features[1].hierarchyLevel, "L2");
  assert.equal(initial.targetStructure.features[1].parentFeatureId, "F1");
  assert.equal(initial.targetStructure.features[2].hierarchyLevel, "UNKNOWN");
  assert.equal(initial.targetStructure.features[2].parentFeatureId, undefined);
});

test("直接进入下一步后使用当前特征生成检索条件，不要求逐项确认", async () => {
  let firstCalls = 0;
  const initial = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => {
    firstCalls++;
    return schema.parse({ features: [{ text: features[0].text }] });
  });
  assert.equal(firstCalls, 1);
  assert.equal(initial.preparationStage, "features");
  assert.deepEqual(initial.routes[0].keywords, []);
  const changedText = "电池包的液冷板连接冷却管路。";
  const confirmed = { ...initial, features: [{ ...initial.features[0], text: changedText }], targetStructure: { ...initial.targetStructure, features: [{ ...initial.targetStructure.features[0], text: changedText, reviewStatus: "MODIFIED" }] } };
  let keywordCalls = 0;
  const result = await generateFeatureSearchPlan(disclosure, confirmed, async (prompt, schema) => {
    keywordCalls++;
    assert.ok(prompt.includes(changedText));
    return schema.parse({ features: [{ id: "F1", keywords: ["液冷板"] }] });
  }, async () => new Map());
  assert.equal(keywordCalls, 1);
  assert.equal(result.preparationStage, "queries");
  assert.equal(result.features[0].text, changedText);
  assert.equal(result.targetStructure.features[0].reviewStatus, "MODIFIED");
  assert.deepEqual(result.routes[0].keywords, ["液冷板"]);
});

test("只对一级特征提词和推荐IPC，二级保留在计划中且不阻断检索确认", async () => {
  const initial = await historicalPlan([
    { text: "电池包温控机制", hierarchyLevel: "L1" },
    { text: "温度传感器检测电池温度", hierarchyLevel: "L2", parentIndex: 1 },
  ]);
  const ids = [];
  const result = await generateFeatureSearchPlan(disclosure, { ...initial, queryScope: "L1" }, async (prompt, schema) => {
    ids.push(oneFeatureId(prompt));
    return schema.parse({ features: [{ id: "F1", keywords: ["电池包"] }] });
  }, async features => { assert.deepEqual(features.map(feature => feature.id), ["F1"]); return new Map(); });
  assert.deepEqual(ids, ["F1"]);
  assert.equal(result.features.length, 2);
  assert.equal(result.routes.length, 1);
  assert.equal(result.queryScope, "L1");
  assert.equal(confirmFeatureSearchPlan(result).routes[0].featureId, "F1");
  const { isFeatureSearchReady } = require("../../src/modules/report/components/report-feature-search-editor.tsx");
  assert.equal(isFeatureSearchReady(result), true);
  assert.throws(() => confirmFeatureSearchPlan({ ...result, routes: [{ ...result.routes[0], featureId: "F2" }] }), /编号无效/);
});

test("显式要求一级检索时不得静默改为全部特征", async () => {
  const initial = await historicalPlan([{ text: "温度传感器检测电池温度", hierarchyLevel: "UNKNOWN" }]);
  await assert.rejects(generateFeatureSearchPlan(disclosure, { ...initial, queryScope: "L1" }, async () => { throw new Error("不应调用模型"); }), /未识别到一级技术特征/);
});

test("模型返回空关键词数组，重试仍为空时提供原文候选", async () => {
  const initial = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: [{ text: features[0].text }] }));
  let calls = 0;
  const result = await generateFeatureSearchPlan(disclosure, initial, async (_prompt, schema) => {
    calls++;
    return schema.parse({ features: [{ id: "F1", keywords: [], expansions: [] }] });
  }, async () => new Map());
  assert.equal(calls, 2);
  assert.deepEqual(result.routes[0].keywords, ["冷却管路"]);
  assert.equal(result.routes[0].keywordStatus, "needs_confirmation");
});

test("十二条特征逐条请求，单项失败不影响其他结果并限制并发", async () => {
  const input = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: Array.from({ length: 12 }, (_, index) => ({ text: `第${index + 1}区域的温度传感器` })) }));
  let active = 0, maxActive = 0;
  const received = [];
  const result = await generateFeatureSearchPlan(disclosure, input, async (prompt, schema) => {
    const data = promptData(prompt);
    assert.equal(data.length, 1);
    const { id } = data[0]; received.push(id);
    active++; maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (id === "F2") throw new Error("模拟提取失败");
    return schema.parse({ features: [{ id, keywords: ["温度传感器"] }] });
  }, async () => new Map());
  assert.equal(received.length, 13);
  assert.equal(new Set(received).size, 12);
  assert.ok(maxActive <= 3);
  assert.deepEqual(result.routes[1].keywords, []);
  assert.equal(result.routes.filter(route => route.keywords.length).length, 11);
  assert.ok(result.warnings.some(warning => warning.startsWith("F2：关键词提取失败")));
});

test("超过十二条技术特征均可保留并生成逐条检索条件", async () => {
  const texts = Array.from({ length: 15 }, (_, index) => `第${index + 1}区域设置温度传感器`);
  const material = { ...disclosure, technicalSolution: `${texts.join("；")}；冷却管路连接液冷板。`, protectionPoints: "", sourceBlocks: [{ id: "DISC-0001", text: "冷却管路连接液冷板。", locator: "原文" }] };
  const initial = await prepareFeatureExtractionPlan(material, async (prompt, schema) => {
    return schema.parse({ features: [...texts, "冷却管路连接液冷板"].map(text => ({ text })) });
  });
  assert.equal(initial.features.length, 16);
  assert.equal(initial.routes.length, 16);
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => schema.parse({ features: [{ id: oneFeatureId(prompt), keywords: [oneFeatureId(prompt) === "F16" ? "液冷板" : "温度传感器"] }] }), async features => recommendFeatureIpc(features, material, async () => [{ code: "H01M10/613", description: "" }]));
  assert.equal(result.features.length, 16);
  assert.equal(result.routes.length, 16);
  assert.ok(result.routes.every(route => route.keywords.length && route.ipcCodes.length));
});

test("超过十二条分层特征可从策略确认进入检索，完整保留特征和检索轮次", async () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const ts = require("typescript");
  const { z } = require("zod");
  const { reportWorkflowContextSchema } = require("../../src/modules/report/contracts.ts");
  const { searchStrategySchema } = require("../../src/modules/patent-search/contracts/agent.ts");
  const { featurePlanFormula } = require("../../src/modules/report/server/feature-search-plan.ts");
  const modelFeatures = Array.from({ length: 14 }, (_, index) => [
    { text: `第${index + 1}区域温度传感器监测机制`, hierarchyLevel: "L1" },
    { text: `第${index + 1}区域温度传感器的布置方式`, hierarchyLevel: "L2", parentIndex: index * 2 + 1 },
  ]).flat();
  const initial = await historicalPlan(modelFeatures);
  const prepared = await generateFeatureSearchPlan(disclosure, { ...initial, queryScope: "L1" }, async (prompt, schema) => schema.parse({ features: [{ id: oneFeatureId(prompt), keywords: ["温度传感器"] }] }), async () => new Map());
  const workflowSource = ts.createSourceFile("workflow.ts", fs.readFileSync("src/modules/report/server/workflows/report-workflow.ts", "utf8"), ts.ScriptTarget.Latest, true);
  function find(node, predicate) {
    if (predicate(node)) return node;
    return ts.forEachChild(node, child => find(child, predicate));
  }
  function execute(name, dependencies) {
    const declaration = find(workflowSource, node => ts.isVariableDeclaration(node) && node.name.getText(workflowSource) === name);
    const property = declaration.initializer.arguments[0].properties.find(item => item.name?.getText(workflowSource) === "execute");
    const scope = { ...dependencies };
    vm.runInNewContext(ts.transpileModule(`globalThis.execute = ${property.initializer.getText(workflowSource)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, scope);
    return scope.execute;
  }
  const { prepareFeatureSchemeReview } = require("../../src/modules/report/server/branch-targets.ts");
  const { reportIpcCodes } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const confirm = execute("confirmStrategyStep", { reportIpcCodes, passedReturnTarget: () => false, confirmFeatureSearchPlan, prepareFeatureSchemeReview, searchStrategySchema, asRecord: value => value || {}, z, featurePlanFormula });
  const input = reportWorkflowContextSchema.parse({ reportId: "00000000-0000-4000-8000-000000000001", disclosure, retrievalPlan: prepared, strategy: { topic: "电池包", keywords: ["温度传感器"], ipcCodes: [] } });
  const confirmed = reportWorkflowContextSchema.parse(await confirm({ inputData: input, resumeData: { decision: "approve" } }));
  assert.equal(confirmed.disclosure.keyTechnicalFeatures.length, 28);
  assert.deepEqual(confirmed.disclosure.keyTechnicalFeatures, prepared.features.map(feature => feature.text));
  assert.equal(confirmed.retrievalPlan.routes.length, 14);
  const { featureStrategy } = require("../../src/modules/report/domain/result-sources.ts");
  const search = execute("searchPatentsStep", { featureStrategy,
    retrieveManualPatents: (state, query) => {
      assert.equal(query.exploration.mode, "hybrid");
      assert.equal(query.formulaLabels.connector, "OR");
      assert.equal(query.formulaLabels.features.length, 14);
      return state;
    } });
  const retrieved = reportWorkflowContextSchema.parse(await search({ inputData: confirmed }));
  assert.equal(retrieved.disclosure.keyTechnicalFeatures.length, 28);
  assert.equal(retrieved.retrievalPlan.targetStructure.features.filter(feature => feature.hierarchyLevel === "L2").length, 14);
  assert.equal(reportWorkflowContextSchema.safeParse({ ...retrieved, disclosure: { ...retrieved.disclosure, keyTechnicalFeatures: [123] } }).success, false);
});

test("关键词提取区分扩展关系，过滤泛词和没有来源的扩展词", async () => {
  const material = { ...disclosure, technicalSolution: "系统使用温度传感器采集电池温度。", protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text: material.technicalSolution }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => {
    assert.ok(prompt.includes("BROADER：上位概念"));
    assert.ok(prompt.includes("NARROWER：下位概念"));
    return schema.parse({ features: [{ id: "F1", keywords: ["系统", "温度传感器", "电池温度"], expansions: [
      { sourceTerm: "温度传感器", term: "测温元件", relation: "SYNONYM" },
      { sourceTerm: "温度传感器", term: "热电偶", relation: "NARROWER" },
      { sourceTerm: "温度传感器", term: "temperature sensor", relation: "ENGLISH" },
      { sourceTerm: "不存在", term: "虚构部件", relation: "SYNONYM" },
      { sourceTerm: "温度传感器", term: "装置", relation: "BROADER" },
    ] }] });
  }, async () => new Map());
  assert.deepEqual(result.routes[0].keywords, ["温度传感器", "电池温度"]);
  assert.deepEqual(result.routes[0].keywordCandidates.map(item => item.relation), ["SYNONYM", "NARROWER", "ENGLISH"]);
  assert.ok(!result.routes[0].formula.includes("热电偶"));
  const withSynonym = { ...result, routes: [{ ...result.routes[0], keywords: ["温度传感器", "测温元件", "电池温度"], keywordGroups: [{ keywords: ["温度传感器", "测温元件"], operator: "OR" }], formula: "" }] };
  const confirmed = confirmFeatureSearchPlan(withSynonym);
  assert.match(confirmed.routes[0].formula, /"温度传感器"[\s\S]* OR [\s\S]*"测温元件"/);
  assert.match(confirmed.routes[0].formula, /AND/);
});

test("模型关键词排除截图中的句子、动作描述和具体数字，保留短名词", async () => {
  const text = "路人取走车底意外掉落私人物品；物体从侧方飞入车底区域；低头观察；手部伸入车底；手部携带物体离开车底；连续动作≤30秒；物体从车底向外移动；利用摄像头识别目标轨迹。";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => {
    assert.match(prompt, /名词或名词性技术术语/);
    return schema.parse({ features: [{ id: "F1", keywords: ["路人取走车底意外掉落私人物品", "物体从侧方飞入车底区域", "低头观察", "手部伸入车底", "手部携带物体离开车底", "连续动作≤30秒", "物体从车底向外移动", "摄像头"], expansions: [
      { term: "摄像头拍摄车底画面", sourceTerm: "摄像头", relation: "RELATED" },
      { term: "30秒动作", sourceTerm: "摄像头", relation: "RELATED" },
      { term: "图像传感器", sourceTerm: "摄像头", relation: "SYNONYM" },
    ] }] });
  }, async () => new Map());
  assert.deepEqual(result.routes[0].keywords, ["摄像头"]);
  assert.deepEqual(result.routes[0].keywordCandidates.map(item => item.term), ["图像传感器"]);
  assert.equal(result.features[0].text, text);
});

test("所有模型词不合规则逐条重试，仍无合格词时留待补充", async () => {
  const text = "物体从侧方飞入车底区域，连续动作≤30秒。";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  let calls = 0;
  const result = await generateFeatureSearchPlan(material, initial, async (_prompt, schema) => { calls++; return schema.parse({ features: [{ id: "F1", keywords: ["连续动作≤30秒"] }] }); }, async () => new Map());
  assert.equal(calls, 2);
  assert.deepEqual(result.routes[0].keywords, []);
  assert.equal(result.routes[0].keywordStatus, "needs_confirmation");
});

test("轨迹过程词精炼为技术术语，精炼结果可回查且扩展词锚点同步", async () => {
  const text = "基于图像飞入方向、雷达加速后静止轨迹与震动强度联合判定物体被踢入的行为识别机制。";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const result = await generateFeatureSearchPlan(material, initial, async (_prompt, schema) => schema.parse({ features: [{ id: "F1", keywords: ["雷达加速后静止轨迹", "震动强度", "行为识别机制", "多普勒测速"], expansions: [{ term: "目标轨迹", sourceTerm: "雷达加速后静止轨迹", relation: "RELATED" }] }] }), async () => new Map());
  assert.deepEqual(result.routes[0].keywords, ["雷达轨迹", "震动强度", "行为识别"]);
  assert.equal(result.routes[0].keywordCandidates[0].sourceTerm, "雷达轨迹");
  assert.equal(result.features[0].text, text);
  assert.ok(result.routes[0].formula.includes("雷达轨迹"));
  assert.ok(!result.routes[0].formula.includes("加速后静止"));
});

test("关键词覆盖适用技术类别，保留无数值的阈值和动作名词", async () => {
  const text = "动力电池热管理系统通过温度传感器进行温度检测和数据传输，依据温度阈值改善电池过热并实现温度均衡。";
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "" };
  const initial = await prepareFeatureExtractionPlan(material, async (_prompt, schema) => schema.parse({ features: [{ text }] }));
  const terms = ["动力电池", "温度传感器", "温度检测", "数据传输", "温度阈值", "电池过热", "温度均衡"];
  const result = await generateFeatureSearchPlan(material, initial, async (prompt, schema) => {
    for (const category of ["核心技术对象", "结构及部件", "技术动作", "技术关系", "控制条件及参数", "技术问题", "技术效果"]) assert.ok(prompt.includes(category));
    for (const example of ["热管理系统", "毫米波雷达", "流量调节", "联动控制", "速度阈值", "散热不均", "散热效率提升"]) assert.ok(prompt.includes(example));
    return schema.parse({ features: [{ id: "F1", keywords: terms }] });
  }, async () => new Map());
  assert.deepEqual(result.routes[0].keywords, terms);
});

test("提词提示通常一至四个、复杂最多六个，注重检索价值且不凑数", async () => {
  const initial = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: [{ text: "液冷板连接冷却管路。" }] }));
  let called = 0;
  const result = await generateFeatureSearchPlan(disclosure, initial, async (prompt, schema) => {
    called++;
    assert.match(prompt, /通常提取1至4个/);
    assert.match(prompt, /最多提取6个/);
    assert.match(prompt, /关键词数量不设最低要求/);
    assert.match(prompt, /普通设备性能参数过滤/);
    assert.match(prompt, /通用流程词和数据内容词过滤/);
    assert.match(prompt, /多传感器同步采集/);
    return schema.parse({ features: [{ id: "F1", keywords: ["液冷板", "冷却管路"] }] });
  }, async () => new Map());
  assert.equal(called, 1);
  assert.deepEqual(result.routes[0].keywords, ["液冷板", "冷却管路"]);
});

test("报告特征确认阶段可保存空检索草稿，实际检索策略仍拒绝空条件", async () => {
  const { searchStrategySchema, searchStrategyFieldsSchema } = require("../../src/modules/patent-search/contracts/agent.ts");
  const { reportWorkflowContextSchema } = require("../../src/modules/report/contracts.ts");
  const draft = { topic: "电池包", keywords: [], ipcCodes: [], sortBy: "relevance", limit: 20, explanation: "等待特征确认" };
  assert.equal(searchStrategyFieldsSchema.safeParse(draft).success, true);
  assert.equal(searchStrategySchema.safeParse(draft).success, false);
  const initial = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: [{ text: features[0].text }] }));
  const result = reportWorkflowContextSchema.safeParse({ reportId: "11111111-1111-4111-8111-111111111111", disclosure, strategy: draft, generatedFormula: "", retrievalPlan: initial });
  assert.equal(result.success, true, result.success ? "" : JSON.stringify(result.error.issues));
});

test("按技术单元提取并保留工程类型、重要性和技术要素", async () => {
  const material = { ...disclosure, technicalSolution: "当温度超过35℃且电池处于充电状态时，控制器启动水泵。", protectionPoints: "" };
  const result = await extractDisclosureFeatures(material, async (prompt, schema) => {
    assert.match(prompt, /固定内容清单/);
    assert.match(prompt, /不生成二级特征/);
    assert.match(prompt, /技术对象。写明执行动作的部件/);
    assert.match(prompt, /触发条件、阈值、范围、单位或执行顺序/);
    assert.match(prompt, /不得补造/);
    return schema.parse({ features: [{ text: material.technicalSolution, featureKinds: ["CONTROL", "PARAMETER"], importanceCandidate: "CORE", technicalDetails: { object: "水泵", action: "启动水泵", condition: "温度超过35℃且电池处于充电状态" }, references: [{ sourceId: "PARSED-SOLUTION", quote: material.technicalSolution }] }] });
  });
  const feature = result.targetStructure.features[0];
  assert.deepEqual(feature.featureKinds, ["CONTROL", "PARAMETER"]);
  assert.equal(feature.importanceCandidate, "CORE");
  assert.equal(feature.technicalDetails.condition, "温度超过35℃且电池处于充电状态");
  assert.equal(feature.reviewStatus, "PENDING");
  assert.equal(feature.citations[0].quote, material.technicalSolution);
});

test("工程类型等可选字段异常时保留有效特征并提示核对", async () => {
  const result = await extractDisclosureFeatures(disclosure, async (_prompt, schema) => schema.parse({ features: [{ text: features[0].text, featureKinds: ["未知"], importanceCandidate: "未知", technicalDetails: { condition: 123 } }] }));
  assert.equal(result.features[0].text, features[0].text);
  assert.equal(result.targetStructure.features[0].featureKinds, undefined);
  assert.ok(result.warnings.some(warning => warning.includes("工程类型")));
});

test("直接提取技术特征，不增加原文完整性或一致性审查调用", async () => {
  const text = "温度传感器控制冷却装置。".repeat(2000);
  const material = { ...disclosure, technicalSolution: text, protectionPoints: "", sourceBlocks: [{ id: "DISC-1", text, locator: "原文段落" }] };
  let calls = 0;
  const result = await extractDisclosureFeatures(material, async (prompt, schema) => {
    calls++;
    assert.match(prompt, /默认交底书已完善/);
    assert.match(prompt, /不是正式权利要求/);
    assert.ok(!prompt.startsWith("独立核对"));
    return schema.parse({ features: [{ text: "温度传感器控制冷却装置。", references: [{ sourceId: "DISC-1", quote: "温度传感器控制冷却装置。" }] }], completenessCheck: { missingItems: [], issues: ["不应展示的原文审查意见"] } });
  });
  assert.equal(calls, 1);
  assert.equal(result.targetStructure.sourceCoverage, undefined);
  assert.equal(result.structureWarning, "");
  assert.ok(!result.warnings.some(warning => /完整性|不应展示/.test(warning)));
  assert.equal(result.targetStructure.features[0].citations[0].quote, "温度传感器控制冷却装置。");
});

test("历史原文审查提示被隐藏，模型提取和关键词错误仍保留", () => {
  const { featureWarnings } = require("../../src/modules/report/domain/feature-warnings.ts");
  assert.deepEqual(featureWarnings(["方案完整性待核查：保护点与说明书不一致", "引用已在所示来源文本中定位；是否支持特征描述仍需用户逐条判断。", "F1：关键词提取失败，请重试。"]), ["F1：关键词提取失败，请重试。"]);
});

test("IPC 按每条技术特征推荐，有分类号时默认启用三种检索式", async () => {
  const recommended = await recommendFeatureIpc(features, disclosure, async (topic, count, options) => {
    assert.equal(count, 5);
    assert.deepEqual(options.keywords, [topic.split("\n")[0]]);
    return [{ code: topic.startsWith(features[0].text) ? "H01M10/613" : "G01K1/14", description: "" }];
  });
  assert.deepEqual(recommended.get("F1"), ["H01M10/613"]);
  let calls = 0;
  const result = await prepareWithIpc(disclosure, async (prompt, schema) => ++calls === 1 ? schema.parse({ features: features.map(({ text }) => ({ text })) }) : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板"] }, { id: "F2", keywords: ["温度传感器"] }]), async () => recommended);
  assert.deepEqual(result.routes[0].ipcCodes, ["H01M10/613"]);
  assert.deepEqual(result.routes[0].searchModes, ["keywords", "keywords_ipc", "ipc"]);
  assert.ok(result.routes[0].formula.includes("H01M10/613"));
  assert.deepEqual(result.routes[1].ipcCodes, ["G01K1/14"]);
  assert.ok(result.routes[1].formula.includes("G01K1/14"));
});

test("IPC 推荐失败不阻断提词，分类号选填并明确提示；旧文件分类号可保留", async () => {
  async function prepare(input) {
    let calls = 0;
    return prepareWithIpc(input, async (prompt, schema) => ++calls === 1 ? schema.parse({ features: features.map(({ text }) => ({ text })) }) : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板"] }, { id: "F2", keywords: ["温度传感器"] }]), async () => { throw new Error("timeout"); });
  }
  const result = await prepare(disclosure);
  assert.equal(result.features.length, 2);
  assert.ok(result.warnings.some(warning => warning.includes("IPC 推荐未完成")));
  assert.equal(result.routes[0].keywords[0], "液冷板");
  assert.deepEqual(result.routes[0].ipcCodes, []);
  assert.deepEqual(result.routes[0].searchModes, ["keywords"]);
  const fallback = await prepare({ ...disclosure, ipcSuggestions: [{ code: "H01M10/613", name: "忽略该模型释义" }] });
  assert.deepEqual(fallback.routes[0].ipcCodes, ["H01M10/613"]);
});

test("逐特征检索配置保留待核对建议词，结构化查询只使用已选关键词", async () => {
  let calls = 0;
  const result = await prepareWithIpc(disclosure, async (prompt, schema) => ++calls === 1
    ? schema.parse({ features: features.map(({ text }) => ({ text })) })
    : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板"], synonyms: ["冷却板"], relatedTerms: ["热管理"] }, { id: "F2", keywords: ["温度传感器"], synonyms: ["测温器"] }]), async () => new Map([["F1", ["H01M10/613"]]]));
  const first = result.routes[0], second = result.routes[1];
  assert.deepEqual(first.suggestedSynonyms, ["冷却板"]);
  assert.deepEqual(first.suggestedRelatedTerms, ["热管理"]);
  assert.deepEqual(second.suggestedSynonyms, ["测温器"]);
  assert.deepEqual(first.keywordQuery.terms, ["液冷板"]);
  assert.equal(first.queryStatus, "pending_validation");
  assert.equal(first.ipcCandidates[0].validationStatus, "FORMAT_VALID_VERSION_UNVERIFIED");
  const confirmed = confirmFeatureSearchPlan(result);
  assert.equal(confirmed.routes[0].queryStatus, "confirmed");
  assert.equal(confirmed.routes[0].id, first.id);
  assert.throws(() => confirmFeatureSearchPlan({ ...result, routes: result.routes.map((route, index) => index ? route : { ...route, ipcCodes: ["无效分类号"] }) }), /IPC 分类号格式无效/);
});

test("先提取原文特征，再逐条提词，每条对应独立检索式", async () => {
  const prompts = [];
  const result = await prepareFeatureSearchPlan(disclosure, async (prompt, schema) => {
    prompts.push(prompt);
    return prompts.length === 1 ? schema.parse({ features: features.map(({ text }) => ({ text })) }) : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板", "冷却管路"] }, { id: "F2", keywords: ["温度传感器", "电池单体"] }]);
  });
  assert.equal(prompts.length, 3);
  assert.equal(oneFeatureId(prompts[1]), "F1");
  assert.equal(oneFeatureId(prompts[2]), "F2");
  assert.ok(!prompts.join("").includes("不要提取的背景词"));
  assert.equal(result.routes.length, 2);
  assert.ok(result.routes[0].formula.includes("液冷板"));
  assert.ok(!result.routes[0].formula.includes("温度传感器"));
  assert.ok(result.routes[1].semanticQuery.includes(features[1].text));
  assert.equal(result.features[0].isInnovation, false);
});

test("无法定位来源的特征保留待确认，关键词编号遗漏不会丢失特征", async () => {
  let first = 0;
  const unlocated = await prepareFeatureSearchPlan(disclosure, async (_prompt, schema) => schema.parse(++first === 1 ? { features: [{ text: "编造特征", references: [{ sourceId: "PARSED-SOLUTION", quote: "不存在的原文" }] }] } : { features: [{ id: "F1", keywords: ["编造特征"] }] }));
  assert.equal(unlocated.targetStructure.features[0].sourceStatus, "UNLOCATED");
  assert.equal(unlocated.targetStructure.features[0].citations.length, 0);
  assert.deepEqual(unlocated.targetStructure.features[0].suggestedQuotes, ["不存在的原文"]);
  assert.equal(unlocated.features[0].text, "编造特征");
  let round = 0;
  const partial = await prepareFeatureSearchPlan(disclosure, async (prompt, schema) => ++round === 1 ? { features: features.map(({ text }) => ({ text })) } : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["温度传感器"] }, { id: "F2", keywords: ["电池单体"] }]));
  assert.deepEqual(partial.routes[0].keywords, ["冷却管路"]);
  assert.equal(partial.routes[0].keywordStatus, "needs_confirmation");
  assert.deepEqual(partial.routes[1].keywords, ["电池单体"]);
  assert.equal(confirmFeatureSearchPlan(partial).routes[0].keywordStatus, "ready");
  round = 0;
  const incomplete = await prepareFeatureSearchPlan(disclosure, async (prompt, schema) => ++round === 1 ? { features: features.map(({ text }) => ({ text })) } : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板"] }]));
  assert.equal(incomplete.features.length, 2);
  assert.deepEqual(incomplete.routes[0].keywords, ["液冷板"]);
  assert.deepEqual(incomplete.routes[1].keywords, ["温度传感器"]);
  assert.ok(incomplete.warnings.some(warning => warning.includes("F2") && warning.includes("提取失败")));
});

test("关键词服务失败时保留原文引用和待确认候选", async () => {
  let calls = 0;
  const result = await prepareFeatureSearchPlan(disclosure, async () => {
    if (++calls === 1) return { features: [{ text: "液冷板连接冷却管路", references: [{ sourceId: "PARSED-SOLUTION", quote: "液冷板连接冷却管路" }] }] };
    throw new Error("关键词服务不可用");
  });
  assert.equal(calls, 3);
  assert.equal(result.features[0].text, "液冷板连接冷却管路");
  assert.equal(result.targetStructure.features[0].citations[0].quote, "液冷板连接冷却管路");
  assert.equal(result.routes[0].keywordStatus, "needs_confirmation");
  assert.ok(result.warnings.some(warning => warning.includes("关键词提取失败")));
  assert.equal(confirmFeatureSearchPlan(result).routes[0].keywordStatus, "ready");
});

test("重复及未知关键词编号不污染对应特征", async () => {
  let calls = 0;
  const result = await prepareFeatureSearchPlan(disclosure, async (prompt) => ++calls === 1
    ? { features: features.map(({ text }) => ({ text })) }
    : oneFeatureId(prompt) === "F1" ? { features: [{ id: "F9", keywords: ["液冷板"] }] } : { features: [{ id: "F2", keywords: ["温度传感器"] }] });
  assert.deepEqual(result.routes[0].keywords, ["冷却管路"]);
  assert.deepEqual(result.routes[1].keywords, ["温度传感器"]);
  assert.ok(result.warnings.some(warning => warning.includes("F1") && warning.includes("提取失败")));
});

test("特征条目有效时，可选字段格式异常不会导致整批失败", async () => {
  let calls = 0;
  const plan = await prepareFeatureSearchPlan(disclosure, async (_prompt, schema) => schema.parse(++calls === 1 ? {
    features: [{ text: "通过液冷板冷却电池", type: "未知类型", references: [{ sourceId: "PARSED-SOLUTION", quote: "电池包设置液冷板" }, { quote: "无来源编号" }], groups: null }, { text: "温度传感器设置于电池单体表面。", references: null }, { text: "" }],
    relations: [{ from: "F1", to: "F2", type: "CONTROL" }, { from: "F9", to: "F2", type: "CONTROL" }], alternatives: [{ feature_ids: ["F1", "F2"] }],
  } : { features: [{ id: "F1", keywords: ["液冷板"] }, { id: "F2", keywords: ["温度传感器"] }] }));
  assert.equal(plan.features.length, 2);
  assert.equal(plan.targetStructure.features[0].citations[0].quote, "电池包设置液冷板");
  assert.equal(plan.targetStructure.features[0].reviewStatus, "PENDING");
  assert.equal(plan.targetStructure.relations.length, 1);
  assert.equal(plan.targetStructure.alternatives.length, 0);
  assert.ok(plan.warnings.some(item => item.includes("来源格式")));
  assert.ok(plan.warnings.some(item => item.includes("第3项特征")));
});

test("模型结构异常时仅重试一次，第二次仍失败时清晰提示", async () => {
  let calls = 0;
  const malformed = () => Object.assign(new Error("模型JSON字段未通过结构校验"), { name: "StructuredOutputError", detail: "invalid_schema" });
  const plan = await prepareFeatureSearchPlan(disclosure, async (_prompt, schema) => {
    calls++;
    if (calls === 1) throw malformed();
    return schema.parse(calls === 2 ? { features: [{ text: features[0].text }] } : { features: [{ id: "F1", keywords: ["液冷板"] }] });
  });
  assert.equal(calls, 3);
  assert.ok(plan.warnings.some(item => item.includes("首次返回格式异常")));
  calls = 0;
  await assert.rejects(prepareFeatureSearchPlan(disclosure, async () => { calls++; throw malformed(); }), /连续两次/);
  assert.equal(calls, 2);
});

test("舍弃无效特征时，关系编号按原始位置安全重映射", async () => {
  let calls = 0;
  const plan = await prepareFeatureSearchPlan(disclosure, async (_prompt, schema) => schema.parse(++calls === 1 ? {
    features: [{ text: "" }, { text: features[0].text }, { text: features[1].text }],
    relations: [{ from: 2, to: 3, type: "CONTROL" }, { from: 1, to: 2, type: "CONTROL" }],
  } : { features: [{ id: "F1", keywords: ["液冷板"] }, { id: "F2", keywords: ["温度传感器"] }] }));
  assert.equal(plan.targetStructure.relations.length, 1);
  assert.equal(plan.targetStructure.relations[0].fromId, "F1");
  assert.equal(plan.targetStructure.relations[0].toId, "F2");
  assert.ok(plan.warnings.some(item => item.includes("技术关系引用")));
});

test("一个未核验关键词不再阻断整个计划，保留同条特征中的有效词", async () => {
  let calls = 0;
  const result = await prepareFeatureSearchPlan(disclosure, async (prompt, schema) => ++calls === 1 ? schema.parse({ features: features.map(({ text }) => ({ text })) }) : oneKeyword(prompt, schema, [{ id: "F1", keywords: ["液冷板", "虚构换热模块"] }, { id: "F2", keywords: ["温度传感器"] }]));
  assert.equal(calls, 3);
  assert.deepEqual(result.routes[0].keywords, ["液冷板"]);
  assert.equal(result.routes[0].keywordStatus, "ready");
  assert.equal((result.warnings || []).some(warning => warning.includes("已排除")), false);
});

test("页面单条重提保留其他条目及当前条目的 IPC", async () => {
  const draft = await prepareFeatureExtractionPlan(disclosure, async (_prompt, schema) => schema.parse({ features: features.map(({ text }) => ({ text })) }));
  draft.routes[0].ipcCodes = ["H01M10/613"];
  draft.routes[1].keywords = ["人工关键词"];
  const result = await generateFeatureSearchPlan(disclosure, draft, async (prompt, schema) => {
    assert.equal(oneFeatureId(prompt), "F1");
    return schema.parse({ features: [{ id: "F1", keywords: ["液冷板"] }] });
  }, async () => assert.fail("单条重提不应重新推荐 IPC"), "F1");
  assert.deepEqual(result.routes[0].keywords, ["液冷板"]);
  assert.deepEqual(result.routes[0].ipcCodes, ["H01M10/613"]);
  assert.deepEqual(result.routes[1], draft.routes[1]);
});

test("只重提无有效关键词的特征一次，成功的条目及特征原文不重做", async () => {
  const prompts = [];
  const result = await prepareFeatureSearchPlan(disclosure, async (prompt, schema) => {
    prompts.push(prompt);
    if (prompts.length === 1) return schema.parse({ features: features.map(({ text }) => ({ text })) });
    const id = oneFeatureId(prompt);
    return schema.parse({ features: [{ id, keywords: [id === "F1" ? "液冷板" : prompt.startsWith("修正") ? "温度传感器" : "虚构传感单元"] }] });
  });
  assert.equal(prompts.length, 4);
  assert.equal(prompts.filter(prompt => prompt.startsWith("修正")).length, 1);
  assert.ok(!prompts.find(prompt => prompt.startsWith("修正")).includes(features[0].text));
  assert.equal(result.routes[1].keywordStatus, "ready");
  assert.equal(result.features[0].text, features[0].text);
});

test("重提失败仍保留可编辑的原文候选，确认后可检索", async () => {
  let calls = 0;
  const result = await prepareFeatureSearchPlan(disclosure, async (prompt) => {
    if (++calls === 1) return { features: features.map(({ text }) => ({ text })) };
    if (!prompt.startsWith("修正")) return { features: [{ id: oneFeatureId(prompt), keywords: ["虚构名称"] }] };
    throw new Error("模型响应超时");
  });
  assert.equal(calls, 5);
  assert.equal(result.features.length, 2);
  assert.ok(result.routes.every(route => route.keywordStatus === "needs_confirmation" && route.formula.length > 0));
  const { searchFormulaWorkflowOutputSchema } = require("../../src/modules/patent-search/contracts/search-formula.ts");
  const prepared = { disclosure, template: "ipc-keywords", strategy: { keywords: [], keywordGroups: [], ipcCodes: [], rationale: "逐特征待确认" }, generatedFormula: "", retrievalPlan: result };
  assert.equal(searchFormulaWorkflowOutputSchema.safeParse(prepared).success, true);
  assert.equal(searchFormulaWorkflowOutputSchema.safeParse({ ...prepared, retrievalPlan: undefined }).success, false);
  assert.equal(confirmFeatureSearchPlan(result).routes[0].keywordStatus, "ready");
});

test("兼容关键词全角、大小写及连字符差异，不允许借此引入新概念", async () => {
  let calls = 0;
  const material = { ...disclosure, technicalSolution: "PWM 控制器与T-Box连接。", protectionPoints: "" };
  const result = await prepareFeatureSearchPlan(material, async (_prompt, schema) => schema.parse(++calls === 1 ? { features: [{ text: material.technicalSolution }] } : { features: [{ id: "F1", keywords: ["ｐｗｍ", "T—Box"] }] }));
  assert.equal(calls, 2);
  assert.equal(result.routes[0].keywordStatus, "ready");
});

test("用户编辑后重建全文AND式及向量查询，并拒绝重复特征路由", () => {
  const input = plan();
  input.routes[0].keywords = ["冷却管路"];
  input.routes[0].formula = '(TIAB-DWPI=("液冷板" OR "冷却管路"))';
  const result = confirmFeatureSearchPlan(input);
  assert.ok(result.routes[0].semanticQuery.endsWith("关键词：冷却管路"));
  assert.ok(!/TIAB|CL=|DESC=|IPC=/.test(result.routes[0].formula));
  assert.equal(result.routes[0].keywordMatch, "all");
  assert.equal(result.routes[0].keywordQuery.operator, "all");
  assert.deepEqual(result.routes[0].keywordQuery.fields, ["title", "abstract", "claims", "description"]);
  input.routes[1].featureId = "F1";
  assert.throws(() => confirmFeatureSearchPlan(input), /重复/);
});

test("逐特征关键词召回，按公开号去重并保留多条特征来源", async () => {
  const calls = [];
  const result = await retrieveReportFeatures(state(), { mode: "keyword", keyword: async route => {
    calls.push(route);
    return { status: "ready", items: route.featureId === "F1" ? [patent("1"), patent("2")] : [patent("other-id", "CN1A"), patent("3")] };
  } });
  assert.equal(calls.length, 2);
  assert.equal(result.retrievalCandidateCount, 3);
  assert.equal(result.searchResult.items[0].retrievalRouteIds.length, 2);
  assert.equal(result.retrievalRounds.length, 2);
});

test("显式混合模式中向量未就绪会记录原因，不冒充语义零命中", async () => {
  const unavailable = await retrieveSemanticFeature("液冷板", [], 20, { config: null });
  assert.equal(unavailable.status, "unavailable");
  const result = await retrieveReportFeatures(state(), { mode: "hybrid", keyword: async () => ({ status: "ready", items: [] }), semantic: async () => unavailable });
  assert.equal(result.searchResult.items.length, 0);
  assert.equal(result.retrievalRounds.find(round => round.routeId.endsWith(":semantic")).status, "pending_vector_index");
  assert.ok(result.retrievalWarnings[0].includes("OpenSearch"));
});

test("纯语义查询只嵌入自然语言，回查版本过滤过期向量，无额外词面条件", async () => {
  const config = getPatentSearchConfig({ OPENSEARCH_URL: "http://localhost:9200", PATENT_EMBEDDING_MODEL: "test", PATENT_EMBEDDING_VERSION: "v1" });
  let embedded, hydrated;
  const result = await retrieveSemanticFeature("液冷板连接冷却管路", [], 20, { config, cache: new VectorReadinessCache(), embed: async text => { embedded = text; return [1, 2]; }, request: async (path, body) => {
    if (path.endsWith("/_mapping")) return { patents_semantic: { mappings: { properties: { title_abstract_vector: { type: "knn_vector", dimension: 2 } } } } };
    if (body.size === 1) return { hits: { hits: [{}] } };
    if (body.query.knn) return { hits: { hits: [{ _source: { patent_id: "1", content_version: "current" } }, { _source: { patent_id: "2", content_version: "old" } }] } };
    hydrated = body;
    return { hits: { hits: ["1", "2"].map(id => ({ _source: { patent_id: id, content_version: "current", title: "专利", abstract: "", ipc_codes: [] } })) } };
  } });
  assert.equal(embedded, "液冷板连接冷却管路");
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, "1");
  assert.ok(!JSON.stringify(hydrated.query).includes("multi_match"));
});

test("技术概念只保留可回查原词，IPC 优先使用核心词和对象，背景概念不引入检索式", async () => {
  const initial = await prepareFeatureExtractionPlan(disclosure, async (_, schema) => schema.parse({ features: [{text: features[0].text}] }));
  let context;
  const result = await generateFeatureSearchPlan(disclosure,initial,async (_,schema)=>schema.parse({features:[{
    id:"F1",keywords:["电池包","液冷板"],
    concepts:[{term:"电池包",role:"技术对象",priority:"重要"},{term:"液冷板",role:"核心部件",priority:"核心"},
      {term:"冷却管路",role:"技术手段",priority:"补充"},{term:"服务器",role:"应用领域",priority:"背景"}],
  }]}),async (_features,_disclosure, _provider, focus)=>{context = focus.get("F1");return new Map();});
  assert.deepEqual(context.keywords,["液冷板","电池包"]);
  const route = result.routes[0];
  assert.deepEqual(route.concepts.map(item=>item.term),["电池包","液冷板","冷却管路"]);
  assert.ok(route.concepts.every(item=>item.source.includes(item.term)));
  assert.doesNotMatch(route.formula,/服务器|冷却管路/);
});
