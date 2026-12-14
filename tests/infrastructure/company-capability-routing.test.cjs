require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  compatibleModelFetch,
  compatibleStructuredOutput,
} = require("../../src/infrastructure/ai/structured-output.ts");
const {
  createStructuredModel,
  createVisionModel,
  createParserModel,
} = require("../../src/infrastructure/ai/task-model.ts");
const {
  getTaskModelConfig,
} = require("../../src/infrastructure/ai/task-model-config.ts");
const { z } = require("zod");
function configure(t, extra = {}) {
  const values = {
    OPENAI_CHAT_MODEL: "deepseek:671b",
    OPENAI_BASE_URL: "http://deepseek.invalid/v1",
    OPENAI_API_KEY: "text-key",
    OPENAI_VISION_MODEL: "qwen3.6-27b",
    OPENAI_VISION_URL: "http://qwen.invalid/v1",
    OPENAI_VISION_API_KEY: "vision-key",
    OPENAI_STRUCTURED_MODEL: "",
    OPENAI_STRUCTURED_BASE_URL: "",
    OPENAI_STRUCTURED_API_KEY: "",
    OPENAI_AGENT_MODEL: "",
    OPENAI_AGENT_BASE_URL: "",
    OPENAI_AGENT_API_KEY: "",
    AI_TEXT_MODEL_FAMILY: "deepseek",
    AI_VISION_MODEL_FAMILY: "qwen",
    AI_STRUCTURED_OUTPUT_MODE: "json_object",
    AI_VISION_STRUCTURED_OUTPUT_MODE: "json_schema",
    AI_TOOL_CALLING_MODE: "compatible",
    AI_VISION_TOOL_CALLING_MODE: "native",
    QWEN_THINKING_MODE: "omit",
    ...extra,
  };
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}
function completion(content, model = "qwen3.6-27b") {
  return new Response(
    JSON.stringify({
      id: "test",
      object: "chat.completion",
      created: 0,
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}
function models() {
  delete require.cache[require.resolve("../../src/infrastructure/ai/model.ts")];
  return require("../../src/infrastructure/ai/model.ts");
}
test("文字任务实例使用DeepSeek，文件解析和图片实例保留Qwen", async (t) => {
  configure(t);
  const text = createStructuredModel();
  assert.equal(text.model, "deepseek:671b");
  assert.equal(text.clientConfig.baseURL, "http://deepseek.invalid/v1");
  assert.equal(text.apiKey, "text-key");
  for (const instance of [createParserModel(), createVisionModel()]) {
    assert.equal(instance.model, "qwen3.6-27b");
    assert.equal(instance.clientConfig.baseURL, "http://qwen.invalid/v1");
    assert.equal(instance.apiKey, "vision-key");
  }
});
test("文字任务可独立配置；文件解析缺配置时不回退文字生成服务", async (t) => {
  configure(t, {
    OPENAI_STRUCTURED_MODEL: "company-qwen-structured",
    OPENAI_STRUCTURED_BASE_URL: "http://structured.invalid/v1",
    OPENAI_STRUCTURED_API_KEY: "task-key",
  });
  const model = createStructuredModel();
  assert.equal(model.model, "company-qwen-structured");
  assert.equal(model.clientConfig.baseURL, "http://structured.invalid/v1");
  assert.equal(getTaskModelConfig("agent").model, "deepseek:671b");
  process.env.OPENAI_STRUCTURED_BASE_URL = "";
  process.env.OPENAI_VISION_URL = "";
  let fetched = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetched = true;
    return completion("{}");
  });
  await assert.rejects(
    createParserModel({ maxRetries: 0 }).invoke("测试"),
    (error) =>
      /不会回退到文字生成模型/.test(`${error.message} ${error.cause?.message}`),
  );
  assert.equal(fetched, false);
});
test("传输兼容层不更换任何请求模型、地址或鉴权，旧路由开关不起作用", async (t) => {
  configure(t, {
    AI_AGENT_REQUEST_MODEL: "vision",
    AI_STRUCTURED_REQUEST_MODEL: "vision",
  });
  const transport = compatibleModelFetch(async (url, init) => {
    assert.equal(url, "http://deepseek.invalid/v1/chat/completions");
    assert.equal(JSON.parse(init.body).model, "deepseek:671b");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer text-key",
    );
    return completion("{}", "deepseek:671b");
  });
  await transport("http://deepseek.invalid/v1/chat/completions", {
    headers: { authorization: "Bearer text-key" },
    body: JSON.stringify({
      model: "deepseek:671b",
      messages: [{ role: "user", content: "json" }],
      response_format: { type: "json_object" },
      tools: [{ type: "function", function: { name: "lookup" } }],
    }),
  });
});
test("文件解析协议保持独立，不继承文字任务prompt_json", async (t) => {
  configure(t, { AI_STRUCTURED_OUTPUT_MODE: "prompt_json" });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(String(url), "http://qwen.invalid/v1/chat/completions");
    assert.equal(body.model, "qwen3.6-27b");
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.thinking, undefined);
    return completion('{"answer":"ok"}');
  });
  const result = await compatibleStructuredOutput(
    createParserModel(),
    z.object({ answer: z.string() }),
  ).invoke("测试");
  assert.deepEqual(result, { answer: "ok" });
});
test("智能体声明名与实际工具请求均为DeepSeek，流式工具结果可解析", async (t) => {
  configure(t);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(String(url), "http://deepseek.invalid/v1/chat/completions");
    assert.equal(body.model, "deepseek:671b");
    assert.equal(body.tool_choice, "auto");
    const first = {
      id: "test",
      object: "chat.completion.chunk",
      created: 0,
      model: body.model,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                type: "function",
                function: { name: "lookup", arguments: '{"query":"电池"}' },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
    return new Response(
      `data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const { patentAgentModel } = models();
  assert.equal(patentAgentModel.modelId, "deepseek:671b");
  const result = await patentAgentModel.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "测试" }] }],
    tools: [
      {
        type: "function",
        name: "lookup",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      },
    ],
    toolChoice: { type: "required" },
  });
  const chunks = [];
  for await (const chunk of result.stream) chunks.push(chunk);
  assert.equal(
    chunks.find((chunk) => chunk.type === "tool-call").toolName,
    "lookup",
  );
});
test("真实Mastra结构化生成直接使用DeepSeek，返回完整object", async (t) => {
  configure(t);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "http://deepseek.invalid/v1/chat/completions");
    assert.equal(JSON.parse(init.body).model, "deepseek:671b");
    return completion('{"answer":"ok"}');
  });
  const { Agent } = require("@mastra/core/agent");
  const { patentStructuredModel } = models();
  assert.equal(patentStructuredModel.modelId, "deepseek:671b");
  const agent = new Agent({
    id: "direct-qwen",
    name: "本地测试",
    instructions: "返回测试结果",
    model: patentStructuredModel,
  });
  const result = await agent.generate("测试", {
    structuredOutput: { schema: z.object({ answer: z.string() }) },
    maxSteps: 1,
  });
  assert.deepEqual(result.object, { answer: "ok" });
});
test("普通文本模型仍直接使用DeepSeek的模型、接口和密钥", async (t) => {
  configure(t);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "http://deepseek.invalid/v1/chat/completions");
    assert.equal(JSON.parse(init.body).model, "deepseek:671b");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer text-key",
    );
    return completion("普通文本", "deepseek:671b");
  });
  const { patentMemoryModel } = models();
  assert.equal(patentMemoryModel.modelId, "deepseek:671b");
  await patentMemoryModel.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "测试" }] }],
  });
});

test("实际专利全文解析保留Qwen，解析后的检索关键词切换DeepSeek", async t => {
  configure(t); const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body); requests.push(body.model);
    if (body.model === "qwen3.6-27b") {
      assert.equal(String(url), "http://qwen.invalid/v1/chat/completions");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer vision-key");
      return completion(JSON.stringify({ inventionName: "温控装置", applicationType: "发明", technicalField: "温控", technicalProblem: "调节温度", technicalSolution: "温度传感器连接控制器并调节水泵。", technicalEffect: "稳定水温", technicalOverview: "温度反馈调节" }));
    }
    assert.equal(body.model, "deepseek:671b");
    assert.equal(String(url), "http://deepseek.invalid/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer text-key");
    return completion('{"keywords":[{"term":"温度传感器","source":"technicalSolution","kind":"COMPONENT"}]}', body.model);
  });
  const { parsePatentContent } = require("../../src/modules/patents/server/services/parse/service.ts");
  const parsed = await parsePatentContent({ bibliographicData: "", title: "温控装置", abstract: "温度反馈调节", claims: "温度传感器连接控制器。", description: "温度传感器连接控制器并调节水泵。", drawings: "" });
  assert.equal(parsed.result.inventionName, "温控装置");
  const { extractDisclosureSearchKeywords } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
  assert.deepEqual(await extractDisclosureSearchKeywords({ inventionName: "温控装置", technicalSolution: parsed.result.technicalSolution, protectionPoints: "" }), ["温度传感器"]);
  assert.deepEqual(requests, ["qwen3.6-27b", "deepseek:671b"]);
});
