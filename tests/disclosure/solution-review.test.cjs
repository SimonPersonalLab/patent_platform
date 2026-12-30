require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runSolutionModel } = require("../../src/modules/disclosure/server/solution-retry.ts");
const { detectionFailureReason } = require("../../src/modules/disclosure/domain/detection-failure.ts");
const { runCancellableOperation, cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");

test("主动检测只调用一次结构化模型，临时故障或格式异常最多补一次，原文不出现在错误中", async t => {
  for (const [key, value] of Object.entries({
    OPENAI_STRUCTURED_MODEL: "qwen3.8-flash", OPENAI_STRUCTURED_BASE_URL: "http://mock.invalid/v1",
    OPENAI_STRUCTURED_API_KEY: "synthetic", AI_TEXT_MODEL_FAMILY: "auto",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
  }
  const queue = [], prompts = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    prompts.push(body.messages.map(message => message.content).join("\n"));
    const next = queue.shift();
    if (typeof next === "number") return Response.json({ error: { message: "private upstream" } }, {
      status: next, headers: { "retry-after": "0" },
    });
    return Response.json({ id: "fixture", object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(next) }, finish_reason: "stop" }] });
  });
  const service = require("../../src/modules/disclosure/server/services/problem-detection/service.ts");
  const technicalSolution = "棘爪与棘轮啮合，限制卷筒反转。";
  const completeness = { level: "complete", reason: "说明了啮合关系及止转作用。", missingItems: [] };
  const valid = { issues: [], figureRequirements: [], completeness };
  const run = () => service.analyzeDisclosureProblems({ technicalSolution },
    { assessCompleteness: true, deadline: Date.now() + 5000 });
  queue.push(valid);
  assert.deepEqual((await run()).completeness, completeness);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes(technicalSolution));
  assert.match(prompts[0], /"completeness":\{"reason":[^}]*"level"/);
  assert.match(prompts[0], /根据实际领域/);
  queue.push({ completeness });
  assert.deepEqual(await service.assessSolutionCompleteness(technicalSolution, Date.now() + 5000), completeness);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /根据实际领域/);
  assert.match(prompts[1], /\{"completeness":\{"reason":[^}]*"level":[^}]*\}\}/);
  assert.ok(prompts[1].includes(technicalSolution));
  assert.doesNotMatch(prompts[1], /figureRequirements/);
  for (const first of [500, 429, { issues: [] }, { ...valid, completeness: { ...completeness, level: "partial" } }]) {
    const before = prompts.length;
    queue.push(first, valid);
    assert.deepEqual((await run()).completeness, completeness);
    assert.equal(prompts.length, before + 2);
  }
  for (const [status, calls, reason] of [[503, 2, /HTTP 503/], [401, 1, /权限/], [403, 1, /权限/]]) {
    const before = prompts.length;
    queue.push(...Array(calls).fill(status));
    await assert.rejects(run, error => {
      assert.match(detectionFailureReason(error), reason);
      assert.doesNotMatch(detectionFailureReason(error), /private upstream|棘爪/);
      return true;
    });
    assert.equal(prompts.length, before + calls);
  }
});

test("生成前评估按正文和附表复用，未评估、复检失败和修改后重新判断，不清空主动检测记录", async t => {
  const service = require("../../src/modules/disclosure/server/services/problem-detection/service.ts");
  const { initialState, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
  const { applyModelResult } = require("../../src/modules/disclosure/domain/quality.ts");
  const { currentChapterReview, chapterReviewDecision } = require("../../src/modules/disclosure/domain/solution-findings.ts");
  const { reviewChapterState } = require("../../src/modules/disclosure/server/chapter-review.ts");
  const { saveDisclosureWritingStep } = require("../../src/modules/disclosure/domain/writing-flow.ts");
  const complete = { level: "complete", reason: "啮合关系清楚。", missingItems: [] };
  const partial = { level: "partial", reason: "未明确啮合对象。", missingItems: ["与谁啮合？"] };
  const vague = { level: "vague", reason: "只有目标。", missingItems: ["如何防止反转？"] };
  const calls = [];
  let output = partial;
  t.mock.method(service, "assessSolutionCompleteness", async text => {
    calls.push(text);
    if (output instanceof Error) throw output;
    return output;
  });
  const base = initialState();
  base.sections.technicalSolution = "棘爪与棘轮啮合，限制卷筒反转。";
  base.sources.push({ id: "u", label: "用户编辑：technicalSolution", text: base.sections.technicalSolution });
  base.problemDetection = { sections: { ...base.sections }, issues: [], tableIds: [], completeness: complete };
  const patches = ["beneficialEffects", "protectionPoints"].map(section => ({ section, reason: "依据原文", content: "限制卷筒反转。" }));
  const apply = (state, chapterReview, section) => stateSchema.parse(applyModelResult(state, {
    reply: "处理完成", facts: [], questions: [], issues: [], chapterReview,
    patches: section ? patches.filter(item => item.section === section) : patches,
  }, { action: section ? "revise" : "generate-benefits", section, operationId: crypto.randomUUID() }));
  const review = state => reviewChapterState(state, "generate-benefits");
  const saved = await review(base);
  assert.deepEqual(saved, { completeness: complete });
  assert.deepEqual(calls, []);
  const first = apply(base, saved);
  assert.equal(first.suggestions.length, 2);
  const edited = saveDisclosureWritingStep(first, { sections: { technicalSolution: "棘爪啮合，卷筒止转。" } });
  assert.equal(currentChapterReview(edited), undefined);
  const next = apply(edited, await review(edited));
  assert.equal(next.suggestions.length, 2);
  assert.ok(next.issues.some(i => i.message.includes("依据可能不充分")));
  assert.deepEqual(next.problemDetection, base.problemDetection);
  assert.deepEqual(await review(next), { completeness: partial });
  const single = apply(next, await review(next), "protectionPoints");
  assert.equal(single.suggestions.length, 2);
  assert.equal(calls.length, 1);

  single.tablePlacements = [{ section: "technicalSolution", sourceId: "u", tableId: crypto.randomUUID() }];
  output = vague;
  const blocked = apply(single, await review(single));
  assert.match(blocked.messages.at(-1).text, /如何防止反转/);
  assert.deepEqual(blocked.suggestions, single.suggestions);
  assert.equal(chapterReviewDecision(await review(blocked)).ready, false);
  assert.equal(calls.length, 2);
  assert.equal(chapterReviewDecision(await review({ ...base, sources: [] })).ready, false);
  assert.equal(calls.length, 2);

  output = Object.assign(new Error("private upstream"), { status: 503 });
  const error = await review({ ...base, solutionDetectionFailure: "前次复检超时" });
  assert.match(error.error, /503/);
  assert.doesNotMatch(error.error, /private upstream/);
  const failed = apply(base, error);
  assert.deepEqual(failed.sections, base.sections);
  assert.deepEqual(failed.suggestions, []);
  output = complete;
  assert.deepEqual(await review(failed), { completeness: complete });
  assert.equal(calls.length, 4);
  const fresh = applyModelResult(blocked, { facts: [], questions: [], patches: [], issues: [],
    reply: "复检完成", solutionCompleteness: complete }, { action: "optimize-solution", solutionScope: "text", operationId: crypto.randomUUID() });
  assert.equal(fresh.chapterReview, undefined);
  assert.deepEqual(await review(fresh), { completeness: complete });
  assert.equal(calls.length, 4);
});

test("限流等待遵守剩余时间和取消，模型超时不启动第二次请求", async () => {
  let calls = 0;
  const limited = () => {
    calls++;
    throw Object.assign(new Error("busy"), { status: 429, headers: new Headers({ "Retry-After": "3" }) });
  };
  await assert.rejects(runSolutionModel(limited, 100, Date.now() + 100), /busy/);
  assert.equal(calls, 1);
  await assert.rejects(runSolutionModel(() => {
    calls++;
    return new Promise(() => {});
  }, 30, Date.now() + 5000), { name: "TimeoutError" });
  assert.equal(calls, 2);
  const id = crypto.randomUUID();
  const pending = runCancellableOperation("fixture", id, () => runSolutionModel(limited, 5000, Date.now() + 5000));
  await new Promise(resolve => setImmediate(resolve));
  const cancelled = assert.rejects(pending, { name: "OperationCancelledError" });
  await cancelOperation("fixture", id);
  await cancelled;
  assert.equal(calls, 3);
});
