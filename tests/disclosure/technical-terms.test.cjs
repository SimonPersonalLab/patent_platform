require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { RunnableLambda } = require("@langchain/core/runnables");
const { isSourceTechnicalTerm, selectTechnicalTerms } = require("../../src/modules/disclosure/domain/technical-terms.ts");

test("中文和混合术语保留各自的参考释义，不拼接词语、不截断型号", () => {
  const source = "本发明采用3D点云配准、激光雷达和IMU惯性测量单元，用于移动机器人定位。";
  const valid = [
    { term: "3D点云配准", explanation: "将不同坐标系的三维点云对齐到同一坐标系的过程。" },
    { term: "激光雷达", explanation: "利用激光测量物体距离的传感器。" },
    { term: "IMU惯性测量单元", explanation: "用于测量加速度和角速度的传感器组件。" },
  ];
  const keywords = [
    { term: "3D点云配准", explanation: " " },
    ...valid.map(({ term, explanation }) => ({ term, explanation: " " + explanation + "\n" })),
    ...["本发明", "点", "激光雷达", "激光定位", "MU惯性测量单元", "激光雷达和IMU惯性测量单元，", "模块", "惯性导航"]
      .map(term => ({ term, explanation: "不应保留" })),
  ];
  assert.deepEqual(selectTechnicalTerms({ keywords }, source), valid);
  assert.equal(isSourceTechnicalTerm("模块", "采集模块"), false);
  assert.equal(isSourceTechnicalTerm("调制器X1", "调制器X12"), false);
  assert.equal(isSourceTechnicalTerm("调制器X1", "调制器X12和调制器X1"), true);
});

test("显式提取仍排除已解释、通用或没有疑点的英文缩写并限制候选数量", () => {
  const source = "本系统采用XYZ、ABC（电池均衡控制）、CNN、AI、NTC、FPE和液冷板。";
  const candidates = ["XYZ", "ABC", "CNN", "AI", "GTR"].map(term => ({
    term, needsExplanation: true, reason: "含义不明",
  }));
  const keywords = [...candidates, { term: "NTC", needsExplanation: false, reason: "已知" },
    { term: "FPE", needsExplanation: true }, { term: "液冷板" }];
  assert.deepEqual(selectTechnicalTerms({ keywords }, source), [
    { term: "XYZ", explanation: "" },
    { term: "液冷板", explanation: "" },
  ]);
  const names = Array.from({ length: 12 }, (_, i) => "增益系数" + i);
  assert.equal(selectTechnicalTerms({ keywords: names.map(term => ({ term })) }, names.join("、")).length, 10);
  assert.throws(() => selectTechnicalTerms({}, source), /格式无效/);
});

test("真实模板区分手动提取和自动优化，模型空结果与调用失败可区分", async () => {
  const file = require.resolve("../../src/modules/disclosure/server/services/explanation-of-keywords/service.ts");
  const prompts = [];
  const term = { term: "激光雷达", explanation: "通过激光测距采集环境点云的传感器。" };
  const abbreviation = { term: "XYZ", explanation: "在本方案中用于处理采集的点云。" };
  const mixed = { keywords: [term, { ...abbreviation, needsExplanation: true, reason: "原文未说明全称" }] };
  const replies = [mixed, mixed, { keywords: [] }, {}];
  const model = RunnableLambda.from(async prompt => {
    prompts.push(prompt.toString());
    return JSON.stringify(replies.shift());
  });
  const load = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@/infrastructure/ai/task-model") return { createStructuredModel: () => model };
    if (name === "@langfuse/langchain") return { CallbackHandler: class {} };
    return load.call(this, name, ...args);
  };
  let service;
  try {
    service = require(file);
  } finally {
    Module._load = load;
    delete require.cache[file];
  }
  const techSolution = "通过激光雷达采集点云，使用 XYZ 处理。";
  const params = { techSolution, includeTechnicalTerms: true };
  assert.deepEqual(await service.generateKeywordsExplanation(params), {
    keywords: [term, abbreviation],
  });
  assert.deepEqual(await service.generateKeywordsExplanation({ techSolution }), { keywords: [abbreviation] });
  assert.match(prompts[0], /中文专业术语/);
  assert.match(prompts[0], /每项填写 explanation/);
  assert.match(prompts[1], /explanation.*不推测全称/);
  assert.doesNotMatch(prompts[1], /中文专业术语/);
  assert.ok(prompts.every(prompt => prompt.includes(techSolution)));
  assert.deepEqual(await service.generateKeywordsExplanation(params), { keywords: [] });
  await assert.rejects(service.generateKeywordsExplanation(params), /术语提取失败/);
  assert.equal(prompts.length, 4);
});
