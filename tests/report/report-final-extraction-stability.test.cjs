require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const checkpoints = require("../../src/infrastructure/ai/preparation-checkpoint.ts");
const model = require("../../src/modules/report/server/feature-search-model.ts");
const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
const jsonValue = value => JSON.parse(JSON.stringify(value));

const material = {
  inventionName: "水泵温控", technicalField: "温度控制", technicalProblem: "", beneficialEffects: "", backgroundTechnology: "",
  technicalSolution: "通过温度传感器采集水温。根据温度反馈调节水泵流量。", protectionPoints: "",
  sourceBlocks: [{ id: "S1", text: "通过温度传感器采集水温。根据温度反馈调节水泵流量。", locator: "技术方案" }],
  keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 31,
};
const unitOutput = { units: [
  { text: "基于温度传感器的水温采集机制", references: [{ referenceId: "E1" }] },
  { text: "基于温度反馈的水泵流量调节机制", references: [{ referenceId: "E2" }] },
] };
const roots = () => unitOutput.units.map((unit, i) => ({ text: unit.text, hierarchyLevel: "L1", unitIds: [`U${i + 1}`] }));
const qualityReviewPrefix = "你是独立的技术特征质量核验智能体";
const emptyReview = { updates: [], additions: [], removals: [], addedRelations: [] };

async function withFakeModel(generate, action) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feature-final-stability-"));
  const originalModel = model.featureSearchJson;
  const originalCheckpoint = checkpoints.preparationCheckpoint;
  model.featureSearchJson = generate;
  checkpoints.preparationCheckpoint = (stage, input, parse, run, options) => originalCheckpoint(stage, input, parse, run, { ...options, directory });
  try { return await action(directory); }
  finally {
    model.featureSearchJson = originalModel;
    checkpoints.preparationCheckpoint = originalCheckpoint;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test("最终结果连同待核对信息冻结，重复打开不再次修复；用户、材料及模型配置隔离", async () => {
  const calls = [];
  await withFakeModel(async (prompt, schema, stage) => {
    if (prompt.startsWith(qualityReviewPrefix)) {
      calls.push("quality_review");
      return schema.parse(emptyReview);
    }
    calls.push(stage);
    if (stage === "units") return schema.parse(unitOutput);
    if (stage === "hierarchy") return schema.parse({ features: [roots()[0]] });
    if (stage === "repair") throw new Error("模拟局部修复超时");
    throw new Error(`不应新增模型阶段：${stage}`);
  }, async () => {
    const run = (scope = "user-a", input = material) => checkpoints.withPreparationCheckpointScope(scope, () => prepareFeatureExtractionPlan(input));
    const first = await run();
    assert.deepEqual(calls, ["units", "hierarchy", "repair", "quality_review"]);
    assert.ok(first.warnings.some(warning => warning.includes("局部分层修正未完成")));
    assert.ok(first.targetStructure.technicalUnitReview.units.some(unit => unit.id === "U2" && !unit.featureIds.length));
    // 修改调用方拿到的对象不应污染磁盘中的最终版本。
    const expected = jsonValue(first);
    first.targetStructure.features[0].text = "用户编辑后的描述";
    const repeat = await run();
    assert.deepEqual(jsonValue(repeat), expected);
    assert.equal(calls.length, 4, "缓存命中必须为零次模型调用，不能重跑修复");
    await run("user-b");
    assert.equal(calls.length, 8, "不能跨用户复用");
    await run("user-a", { ...material, technicalProblem: "避免水温过高" });
    assert.equal(calls.length, 12, "提取上下文变化必须重新生成");
    const previous = process.env.OPENAI_CHAT_MODEL;
    try {
      process.env.OPENAI_CHAT_MODEL = `${previous || "test"}-changed`;
      await run();
      assert.equal(calls.length, 16, "模型配置变化不能读取旧最终版本");
    } finally {
      if (previous === undefined) delete process.env.OPENAI_CHAT_MODEL;
      else process.env.OPENAI_CHAT_MODEL = previous;
    }
  });
});

test("失败不冻结，成功后缓存提取和核验结果，无用户作用域时各自执行", async () => {
  let fail = true;
  const calls = [];
  await withFakeModel(async (prompt, schema, stage) => {
    if (prompt.startsWith(qualityReviewPrefix)) {
      calls.push("quality_review");
      return schema.parse(emptyReview);
    }
    calls.push(stage);
    if (fail) throw new Error("模拟模型服务不可用");
    if (stage === "units") return schema.parse(unitOutput);
    assert.equal(stage, "hierarchy");
    return schema.parse({ features: roots() });
  }, async directory => {
    const run = () => checkpoints.withPreparationCheckpointScope("user-a", () => prepareFeatureExtractionPlan(material));
    await assert.rejects(run(), /模型服务不可用/);
    assert.deepEqual(await fs.readdir(directory), []);
    fail = false;
    const recovered = await run();
    assert.deepEqual(calls, ["units", "units", "hierarchy", "quality_review"]);
    assert.deepEqual(jsonValue(await run()), jsonValue(recovered));
    assert.equal(calls.length, 4);
    await prepareFeatureExtractionPlan(material);
    await prepareFeatureExtractionPlan(material);
    assert.equal(calls.length, 10, "没有用户身份时各自执行，不进入共享缓存");
  });
});

test("两个并发窗口不同的有效候选统一采用先完成版本，后完成者不能覆盖", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feature-final-commit-"));
  let started = 0, release;
  const ready = new Promise(resolve => release = resolve);
  const invoke = text => checkpoints.preparationCheckpoint("features-final", "same-material", value => {
    assert.equal(typeof value.text, "string"); return value;
  }, async () => {
    if (++started === 2) release();
    await ready;
    return { text };
  }, { scope: "user-a", directory, firstResultWins: true });
  try {
    const [one, two] = await Promise.all([invoke("候选一"), invoke("候选二")]);
    assert.equal(started, 2);
    assert.deepEqual(one, two);
    assert.deepEqual(await invoke("不能覆盖的新候选"), one);
    assert.equal(started, 2);
    const names = await fs.readdir(directory);
    assert.equal(names.length, 1);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, names[0]), "utf8")).value, one);
    // 过期或损坏的最终缓存可以恢复，不能永远阻止新版本提交。
    await fs.writeFile(path.join(directory, names[0]), JSON.stringify({ expires: 0, value: one }));
    assert.deepEqual(await invoke("过期后新结果"), { text: "过期后新结果" });
    await fs.writeFile(path.join(directory, names[0]), "broken");
    assert.deepEqual(await invoke("损坏后新结果"), { text: "损坏后新结果" });
    assert.equal((await fs.readdir(directory)).length, 1);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
