require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../../src/infrastructure/ai/structured-output.ts");
const runtime = require("../../src/infrastructure/ai/runtime-config.ts");
const budget = require("../../src/modules/patent-search/server/preparation-budget.ts");
const { withVisionCapacity } = require("../../src/infrastructure/ai/model-concurrency.ts");
const { withVisualRetry } = require("../../src/modules/disclosure/server/services/disclosure-parse/visual-retry.ts");
const { z } = require("zod");
const schema = z.object({ value: z.string() });

function configure(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
}
const models = {
  OPENAI_CHAT_MODEL: "deepseek-v3", OPENAI_BASE_URL: "http://text.invalid/v1", OPENAI_API_KEY: "text-test",
  OPENAI_VISION_MODEL: "qwen3.6", OPENAI_VISION_URL: "http://vision.invalid/v1", OPENAI_VISION_API_KEY: "vision-test",
  AI_STRUCTURED_OUTPUT_MODE: "json_object", AI_VISION_STRUCTURED_OUTPUT_MODE: "json_object",
  DEEPSEEK_JSON_THINKING: "disabled", QWEN_THINKING_MODE: "disabled", QWEN_THINKING_PARAMETER: "chat_template_kwargs",
};
test("DeepSeek文本参数不流入Qwen图像请求，系统消息合并且图像不丢失", async t => {
  configure(t, models);
  const sent = [];
  const fetcher = adapter.compatibleModelFetch(async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response("ok"); });
  for (const model of ["deepseek-v3", "qwen3.6"]) {
    await fetcher(`http://${model === "deepseek-v3" ? "text" : "vision"}.invalid/v1/chat/completions`, { body: JSON.stringify({
      model, messages: [{ role: "system", content: "规则" }, { role: "user", content: model === "qwen3.6" ? [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] : "json" }, { role: "system", content: "返回要求" }],
      response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
    }) });
  }
  assert.deepEqual(sent[0].thinking, { type: "disabled" });
  assert.equal(sent[0].chat_template_kwargs, undefined);
  assert.equal(sent[1].thinking, undefined);
  assert.deepEqual(sent[1].chat_template_kwargs, { enable_thinking: false });
  assert.equal(sent[1].response_format.type, "json_object");
  assert.equal(sent[1].messages.filter(message => message.role === "system").length, 1);
  assert.equal(sent[1].messages[1].content[0].type, "image_url");
});

test("视觉prompt_json独立于文本json_object，局部Schema约束仍保留", async t => {
  configure(t, { ...models, AI_VISION_STRUCTURED_OUTPUT_MODE: "prompt_json" });
  assert.equal(adapter.jsonResponseFormat(schema, "text").type, "json_object");
  assert.equal(adapter.jsonResponseFormat(schema, "image", { model: "qwen3.6", baseURL: models.OPENAI_VISION_URL }), undefined);
  const fetcher = adapter.compatibleModelFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.response_format, undefined);
    assert.match(body.messages[0].content, /返回结构约束/);
    return new Response("ok");
  });
  await fetcher("http://vision.invalid/v1/chat/completions", { body: JSON.stringify({ model: "qwen3.6", messages: [{ role: "user", content: "输入" }], response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } } }) });
});

test("公司自定义模型别名也能显式选择不同模型族，不依赖名称猜测", async t => {
  configure(t, { ...models, OPENAI_CHAT_MODEL: "text-service", OPENAI_VISION_MODEL: "image-service", AI_TEXT_MODEL_FAMILY: "deepseek", AI_VISION_MODEL_FAMILY: "qwen" });
  assert.equal(adapter.isDeepSeekConfigured({ model: "text-service" }), true);
  assert.equal(adapter.isDeepSeekConfigured({ model: "image-service" }), false);
  const fetcher = adapter.compatibleModelFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.thinking, undefined);
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.equal(body.messages[0].role, "system");
    return new Response("ok");
  });
  await fetcher("http://vision.invalid/v1/chat/completions", { body: JSON.stringify({ model: "image-service", messages: [{ role: "user", content: "输入" }, { role: "system", content: "规则" }] }) });
});

test("真实LangChain页面读取向Qwen独立接口发送兼容参数并校验最终JSON", async t => {
  configure(t, { ...models, AI_RUNTIME_PROFILE: "slow" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.equal(String(url), "http://vision.invalid/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer vision-test");
    assert.equal(body.model, "qwen3.6");
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.thinking, undefined);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    return new Response(JSON.stringify({ id: "mock", object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ blocks: [{ kind: "text", text: "页面正文" }], unreadable: false, nativeTextUsable: false }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { headers: { "content-type": "application/json" } });
  });
  const { recognizeDisclosurePage } = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  const result = await recognizeDisclosurePage({ page: 1, mime: "image/jpeg", data: Buffer.from("test-page") });
  assert.equal(result.blocks[0].text, "页面正文");
  assert.equal(calls, 1);
});

test("slow配置同步延长SDK、阶段和总预算，显式值优先且拒绝无效值", t => {
  configure(t, { AI_RUNTIME_PROFILE: "slow", AI_TEXT_TIMEOUT_MS: undefined, AI_VISION_TIMEOUT_MS: undefined,
    SEARCH_KEYWORD_TIMEOUT_MS: undefined, SEARCH_PREPARATION_TIMEOUT_MS: undefined, REPORT_PREPARATION_TIMEOUT_MS: undefined, REPORT_UNITS_TIMEOUT_MS: undefined });
  assert.equal(runtime.textModelTimeoutMs(), 300000);
  assert.equal(runtime.visionModelTimeoutMs(), 240000);
  assert.equal(budget.keywordExtractionTimeoutMs(), 180000);
  assert.equal(budget.preparationTimeoutMs(), 1800000);
  assert.equal(budget.featureStageTimeoutMs("units"), 300000);
  assert.equal(budget.reportPreparationTimeoutMs(), 1800000);
  configure(t, { AI_VISION_TIMEOUT_MS: "400000" });
  assert.equal(runtime.visionModelTimeoutMs(), 400000);
  process.env.AI_VISION_TIMEOUT_MS = "-1";
  assert.throws(runtime.visionModelTimeoutMs, /AI_VISION_TIMEOUT_MS/);
});

test("慢服务超时不立即重复发送；JSON格式错误仍可补做一次", async t => {
  configure(t, { AI_RUNTIME_PROFILE: "slow" });
  let calls = 0;
  await assert.rejects(withVisualRetry(async () => { calls++; throw Object.assign(new Error("timeout"), { name: "TimeoutError", deadlineScope: "stage" }); }), /timeout/);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal(await withVisualRetry(async retry => { calls++; if (!retry) throw new Error("invalid_json"); return "ok"; }), "ok");
  assert.equal(calls, 2);
});

test("多个文档共享视觉并发上限，等待任务取消后不会调用模型", async t => {
  configure(t, { AI_VISION_MAX_CONCURRENT: "1" });
  let unblock, active = 0, peak = 0, cancelledRan = false;
  const first = withVisionCapacity(new AbortController().signal, async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => { unblock = resolve; }); active--; });
  await new Promise(resolve => setImmediate(resolve));
  const controller = new AbortController();
  const cancelled = withVisionCapacity(controller.signal, async () => { cancelledRan = true; });
  controller.abort(new Error("用户取消"));
  await assert.rejects(cancelled, /用户取消/);
  const last = withVisionCapacity(new AbortController().signal, async () => { active++; peak = Math.max(peak, active); active--; });
  unblock();
  await Promise.all([first, last]);
  assert.equal(peak, 1);
  assert.equal(cancelledRan, false);
});

test("慢请求主动取消保留取消原因，即使SDK不响应取消也及时结束等待", async () => {
  const { withModelDeadline } = require("../../src/modules/disclosure/server/model-deadline.ts");
  const controller = new AbortController();
  const reason = Object.assign(new Error("用户停止"), { name: "OperationCancelledError" });
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const pending = withModelDeadline(async () => { started(); return new Promise(() => {}); }, controller.signal, 10000);
  await ready;
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(withModelDeadline(async () => "不能运行", controller.signal, 10000), error => error === reason);
});
