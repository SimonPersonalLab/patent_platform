require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { preparationCheckpoint, withPreparationCheckpointScope } = require("../../src/infrastructure/ai/preparation-checkpoint.ts");
const { evidenceCatalog, hydrateFeatureEvidence } = require("../../src/modules/report/server/services/disclosure-feature-extraction/compact-evidence.ts");
const { identifyTechnicalUnits } = require("../../src/modules/report/server/services/disclosure-feature-extraction/technical-units.ts");
const { featureStageTimeoutMs, reportPreparationTimeoutMs, withPreparationBudget, preparationCall } = require("../../src/modules/patent-search/server/preparation-budget.ts");
const { runCancellableOperation, cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");

test("编号引用逐字回填，跨句条件和表格来源不丢失；层级复用单元引用", async () => {
  const blocks = [{ id: "table-cell-1", text: "温度超过35℃时启动水泵。流量范围为2至5升。" }];
  const result = await identifyTechnicalUnits(blocks[0].text, blocks, {}, async (prompt, schema) => {
    assert.match(prompt, /referenceId/);
    return schema.parse({ units: [{ text: "水泵温度反馈调节", references: [{ referenceId: "E1" }, { referenceId: "E2" }] }] });
  });
  assert.equal(result.units[0].references.map(r => r.quote).join(""), blocks[0].text);
  assert.ok(result.units[0].references.every(r => r.sourceId === "table-cell-1"));
  const hydrated = hydrateFeatureEvidence({ features: [{ text: "水泵调节", unitIds: ["U1"], references: [] }] }, result.units, evidenceCatalog(blocks));
  assert.deepEqual(hydrated.features[0].references, result.units[0].references);
});

test("长文单元超过8个句级引用仍可提取，分层不得截断原文依据", async () => {
  const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
  const sentences = Array.from({ length: 24 }, (_, i) => `第${i + 1}通道低于${i + 5}℃时控制对应水泵流量。`);
  const text = sentences.join("");
  const input = { inventionName: "多通道温控", technicalField: "温控", technicalProblem: "", beneficialEffects: "", backgroundTechnology: "",
    technicalSolution: text, protectionPoints: "", sourceBlocks: [{ id: "S1", text, locator: "技术方案" }], ipcSuggestions: [], searchKeywords: [], keyTechnicalFeatures: [], sourceTextLength: text.length };
  const result = await prepareFeatureExtractionPlan(input, async (prompt, schema) => schema.parse(prompt.startsWith("第一阶段：")
    ? { units: [{ text: "多通道水泵温度反馈调节", references: sentences.map((_, i) => ({ referenceId: `E${i + 1}` })) }] }
    : { features: [{ text: "基于多通道温度反馈的水泵流量调节机制", hierarchyLevel: "L1", unitIds: ["U1"], references: [] }] }));
  assert.equal(result.targetStructure.features[0].citations.length, 24);
  assert.equal(result.targetStructure.features[0].citations.map(r => r.quote).join(""), text);
  assert.equal(result.targetStructure.technicalUnitReview.units[0].references.length, 24);
});

test("磁盘断点保留成功阶段，失败不缓存；用户和版本隔离，损坏缓存可恢复", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feature-preparation-"));
  const parse = v => { assert.equal(typeof v.ok, "boolean"); return v; };
  let calls = 0;
  const invoke = (scope, input = "version1") => withPreparationCheckpointScope(scope, () => preparationCheckpoint("units", input, parse, async () => { calls++; return { ok: true }; }, { directory }));
  try {
    await invoke("user1");
    await assert.rejects(withPreparationCheckpointScope("user1", () => preparationCheckpoint("hierarchy", "version1", parse, async () => { throw new Error("timeout"); }, { directory })), /timeout/);
    await invoke("user1");
    assert.equal(calls, 1, "失败阶段重试时复用已成功的单元阶段");
    await invoke("user2"); await invoke("user1", "version2");
    assert.equal(calls, 3);
    for (const name of await fs.readdir(directory)) await fs.writeFile(path.join(directory, name), "broken");
    await invoke("user1"); assert.equal(calls, 4);
    assert.ok((await fs.readdir(directory)).every(name => !name.endsWith(".tmp")));
  } finally {
    assert.ok(directory.startsWith(path.join(os.tmpdir(), "feature-preparation-")));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("取消后迟到的模型结果不能保存为断点", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feature-preparation-"));
  let release, started;
  const ready = new Promise(resolve => started = resolve);
  const pending = runCancellableOperation("owner", "test-checkpoint", () => preparationCheckpoint("units", "x", v => v,
    async () => { started(); await new Promise(resolve => release = resolve); return { ok: true }; }, { scope: "owner", directory }));
  try {
    await ready;
    const rejected = assert.rejects(pending);
    await cancelOperation("owner", "test-checkpoint"); release(); await rejected;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await fs.readdir(directory)).length, 0);
  } finally {
    assert.ok(directory.startsWith(path.join(os.tmpdir(), "feature-preparation-")));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("各阶段时限分别配置，阶段重试仍受总体预算约束", async () => {
  assert.equal(featureStageTimeoutMs("units"), 90000);
  assert.equal(featureStageTimeoutMs("hierarchy"), 120000);
  assert.equal(featureStageTimeoutMs("repair"), 45000);
  assert.equal(reportPreparationTimeoutMs(), 360000);
  await assert.rejects(withPreparationBudget(() => preparationCall(() => new Promise(() => {}), 1000), 20), error => error.deadlineScope === "overall");
});
