require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildRetrievalPlan } = require("../../src/modules/patent-search/server/services/retrieval-plan/service.ts");
const { retrievalPlanSchema, retrievalRouteSchema } = require("../../src/modules/patent-search/contracts/retrieval.ts");

const strategy = { topic: "永磁电机", keywords: ["永磁电机", "转子", "隔磁桥", "磁钢"], ipcCodes: ["H02K1/27"], sortBy: "relevance", limit: 10 };
function disclosure(extra = {}) {
  return {
    inventionName: "新能源汽车电动机技术方案".repeat(15),
    technicalField: "新能源汽车及电机技术领域".repeat(15),
    technicalSolution: "转子铁芯具有隔磁桥和磁钢。".repeat(80) + "隔磁桥末端厚度为0.8毫米。",
    keyTechnicalFeatures: [], backgroundTechnology: "背景", technicalProblem: "问题", beneficialEffects: "效果",
    searchKeywords: [], ipcSuggestions: [], sourceTextLength: 5000,
    ...extra,
  };
}

test("长标题、长技术领域不进入路由关键词，完整长特征仍可校验和比对", () => {
  const feature = "转子结构含隔磁桥、磁钢，并按比例连接。".repeat(35) + "末端厚度为0.8毫米。";
  const input = disclosure({ keyTechnicalFeatures: [feature] });
  const plan = buildRetrievalPlan(input, strategy);
  assert.equal(retrievalPlanSchema.safeParse(plan).success, true);
  assert.equal(plan.features[0].text, feature);
  assert.ok(plan.features[0].text.endsWith("末端厚度为0.8毫米。"));
  for (const route of plan.routes) {
    assert.ok(route.keywords.every((word) => word.length <= 100));
    assert.ok(route.keywords.every((word) => strategy.keywords.includes(word)));
    assert.ok(!route.keywords.includes(input.inventionName));
    assert.ok(!route.keywords.includes(input.technicalField));
  }
  assert.deepEqual(plan.routes.find((route) => route.id === "topic").keywords, strategy.keywords);
});

test("没有单列特征时保留完整方案作为比对基准，不截断末尾参数", () => {
  const input = disclosure();
  const plan = buildRetrievalPlan(input, strategy);
  assert.equal(plan.features.length, 1);
  assert.equal(plan.features[0].text, input.technicalSolution);
  assert.equal(plan.features[0].isInnovation, false);
  assert.ok(plan.routes.find((route) => route.purpose === "SEMANTIC").semanticQuery);
  assert.ok(plan.routes.every((route) => route.keywords.every((word) => strategy.keywords.includes(word))));
});

test("已拆分的12项技术特征完整保留，不再重复追加整篇方案或标题", () => {
  const features = Array.from({ length: 12 }, (_, i) => `第${i + 1}项转子结构包含独立的连接关系与尺寸限制`);
  const plan = buildRetrievalPlan(disclosure({ keyTechnicalFeatures: features }), strategy);
  assert.deepEqual(plan.features.map((item) => item.text), features);
  assert.equal(plan.routes.length <= 8, true);
  assert.ok(plan.features.every((item) => item.importance === "CORE"));
});

test("关键词仍保留100字校验，不通过放宽短关键词限制掩盖问题", () => {
  assert.equal(retrievalRouteSchema.safeParse({ id: "test", purpose: "TOPIC", label: "测试", keywords: ["词".repeat(101)], keywordMatch: "any", ipcCodes: [] }).success, false);
});
