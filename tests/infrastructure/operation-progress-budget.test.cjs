require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { AsyncResource } = require("node:async_hooks");
const { randomUUID } = require("node:crypto");
const { runCancellableOperation, markOperationProgress, cancelOperation, onOperationCancel } = require("../../src/infrastructure/operations/cancellation.ts");
const { reportClassificationProgress } = require("../../src/modules/report/server/classification-progress.ts");
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test("文献分析单次模型和停滞窗口独立于旧180秒配置", t => {
  const keys = ["AI_RUNTIME_PROFILE", "AI_TEXT_TIMEOUT_MS", "REPORT_WORKFLOW_TIMEOUT_MS", "REPORT_ANALYSIS_IDLE_TIMEOUT_MS", "REPORT_CLASSIFICATION_MODEL_TIMEOUT_MS"];
  for (const key of keys) { const old = process.env[key]; delete process.env[key]; t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old); }
  process.env.AI_RUNTIME_PROFILE = "standard";
  const config = require("../../src/infrastructure/ai/runtime-config.ts");
  assert.equal(config.textModelTimeoutMs(), 120000);
  assert.equal(config.reportClassificationModelTimeoutMs(), 600000);
  assert.equal(config.reportAnalysisIdleTimeoutMs(), 1200000);
  process.env.REPORT_ANALYSIS_IDLE_TIMEOUT_MS = "180000";
  process.env.AI_TEXT_TIMEOUT_MS = "1500000";
  assert.equal(config.reportClassificationModelTimeoutMs(), 1500000);
  assert.equal(config.reportAnalysisIdleTimeoutMs(), 1560000);
  process.env.AI_RUNTIME_PROFILE = "slow";
  process.env.AI_TEXT_TIMEOUT_MS = "300000";
  process.env.REPORT_CLASSIFICATION_MODEL_TIMEOUT_MS = "900000";
  assert.equal(config.reportClassificationModelTimeoutMs(), 900000);
  assert.equal(config.reportAnalysisIdleTimeoutMs(), 1200000);
});

test("无整批截止点时多次慢速阶段累计超过旧总时限仍完成", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred(), steps = Array.from({ length: 4 }, deferred), progressed = Array.from({ length: 4 }, deferred);
  const run = runCancellableOperation("slow-classification", randomUUID(), async () => {
    started.resolve();
    for (let i = 0; i < steps.length; i++) {
      await steps[i].promise;
      markOperationProgress();
      progressed[i].resolve();
    }
    return "分类完成";
  }, { timeoutMs: null, idleTimeoutMs: 60 });
  await started.promise;
  for (let i = 0; i < steps.length; i++) {
    t.mock.timers.tick(50);
    steps[i].resolve();
    await progressed[i].promise;
  }
  assert.equal(await run, "分类完成");
});

test("复现旧预算只留10秒给C；阶段进展续期后C可以完成且不改变模型调用", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const renewed of [false, true]) {
    const started = deferred(), earlierDone = deferred(), verifyStarted = deferred(), verifyDone = deferred();
    const run = runCancellableOperation("verify-budget", randomUUID(), async () => {
      started.resolve(); await earlierDone.promise;
      await reportClassificationProgress({ phase: "verify", completed: 10, total: 10, failed: 0 });
      verifyStarted.resolve(); await verifyDone.promise; return "C已核对";
    }, renewed ? { timeoutMs: 1000, idleTimeoutMs: 180 } : { timeoutMs: 180 });
    const assertion = renewed ? assert.doesNotReject(run) : assert.rejects(run, error => error.timedOut && error.timeoutKind === "overall");
    await started.promise; t.mock.timers.tick(170); earlierDone.resolve(); await verifyStarted.promise;
    t.mock.timers.tick(30); verifyDone.resolve(); await assertion;
    if (renewed) assert.equal(await run, "C已核对");
  }
});

test("持续无业务进展仍按停滞时限结束并清理，不无限等待", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred(); let cleaned = 0;
  const run = runCancellableOperation("idle", randomUUID(), async () => {
    await onOperationCancel(async () => { cleaned++; }); started.resolve(); return new Promise(() => {});
  }, { timeoutMs: 200, idleTimeoutMs: 40 });
  const rejected = assert.rejects(run, error => error.timedOut && error.timeoutKind === "idle" && error.deadlineScope === "stage");
  await started.promise; t.mock.timers.tick(41); await rejected; assert.equal(cleaned, 1);
});

test("有进展也不能突破最终总上限", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred(), steps = Array.from({ length: 3 }, deferred), progressed = Array.from({ length: 3 }, deferred);
  const run = runCancellableOperation("maximum", randomUUID(), async () => {
    started.resolve(); for (let i = 0; i < steps.length; i++) { await steps[i].promise; markOperationProgress(); progressed[i].resolve(); }
    return new Promise(() => {});
  }, { timeoutMs: 100, idleTimeoutMs: 40 });
  const rejected = assert.rejects(run, error => error.timedOut && error.timeoutKind === "overall");
  await started.promise;
  for (let i = 0; i < steps.length; i++) { t.mock.timers.tick(30); steps[i].resolve(); await progressed[i].promise; }
  t.mock.timers.tick(11); await rejected;
});

test("用户取消优先于续期，晚到进展不能复活已取消操作", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = randomUUID(), started = deferred(); let touch, cleaned = 0;
  const run = runCancellableOperation("cancel-progress", id, async () => {
    touch = AsyncResource.bind(markOperationProgress); await onOperationCancel(async () => { cleaned++; }); started.resolve(); return new Promise(() => {});
  }, { timeoutMs: 200, idleTimeoutMs: 40 });
  const rejected = assert.rejects(run, error => !error.timedOut);
  await started.promise; t.mock.timers.tick(30); touch(); await cancelOperation("cancel-progress", id); await rejected;
  assert.throws(touch, /已取消/); t.mock.timers.tick(1000); assert.equal(cleaned, 1);
});

test("未启用停滞预算的其他操作仍保持原有固定总时限", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = deferred(); let touch;
  const run = runCancellableOperation("unchanged", randomUUID(), async () => { touch = AsyncResource.bind(markOperationProgress); started.resolve(); return new Promise(() => {}); }, { timeoutMs: 40 });
  const rejected = assert.rejects(run, error => error.timeoutKind === "overall");
  await started.promise; t.mock.timers.tick(30); touch(); t.mock.timers.tick(11); await rejected;
});
