require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  getVisionModelConfig,
} = require("../../src/infrastructure/ai/vision-model-config.ts");

test("视觉模型独立配置，缺省时不继承DeepSeek的模型、密钥或地址", () => {
  const env = {
    OPENAI_CHAT_MODEL: "chat",
    OPENAI_API_KEY: "chat-key",
    OPENAI_BASE_URL: "https://chat.invalid/v1",
  };
  assert.deepEqual(getVisionModelConfig(env), {
    model: "qwen3.6-27b",
    apiKey: "not-required",
    baseURL: undefined,
  });
  assert.deepEqual(
    getVisionModelConfig({
      ...env,
      OPENAI_VISION_MODEL: "vision",
      OPENAI_VISION_API_KEY: "vision-key",
      OPENAI_VISION_URL: "https://vision.invalid/v1",
    }),
    {
      model: "vision",
      apiKey: "vision-key",
      baseURL: "https://vision.invalid/v1",
    },
  );
  assert.equal(
    getVisionModelConfig({
      ...env,
      OPENAI_VISION_URL: "https://legacy.invalid/v1",
    }).baseURL,
    "https://legacy.invalid/v1",
  );
});

test("结构化专利解析和图片解析在创建请求时均选择Qwen服务", async () => {
  const values = {
    OPENAI_CHAT_MODEL: "deepseek-flash",
    OPENAI_BASE_URL: "https://api.deepseek.com/v1",
    OPENAI_API_KEY: "chat-key",
    OPENAI_VISION_MODEL: "vision-model",
    OPENAI_VISION_URL: "https://vision.invalid/v1",
    OPENAI_VISION_API_KEY: "vision-key",
    AI_STRUCTURED_OUTPUT_MODE: "auto",
    DEEPSEEK_JSON_THINKING: "auto",
  };
  const old = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, values);
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  const calls = [];
  ChatOpenAI.prototype.invoke = async function (_messages, options) {
    calls.push({
      model: this.model,
      apiKey: this.apiKey,
      baseURL: this.clientConfig.baseURL,
      kwargs: this.modelKwargs,
      responseFormat: options.response_format.type,
    });
    return {
      content: JSON.stringify({
        inventionName: "名称",
        applicationType: "发明",
        technicalField: "领域",
        technicalProblem: "问题",
        technicalSolution: "方案",
        technicalEffect: "效果",
        technicalOverview: "该方案通过限位结构固定组件。",
      }),
      response_metadata: { finish_reason: "stop" },
    };
  };
  try {
    const {
      analyzePatentContent,
    } = require("../../src/modules/patents/server/services/parse/service.ts");
    const input = {
      title: "名称",
      abstract: "摘要",
      description: "说明",
      claims: "权利要求",
      drawings: "",
      bibliographicData: "",
    };
    await analyzePatentContent(input);
    await analyzePatentContent(input, [
      {
        name: "图1.png",
        mime: "image/png",
        dataUrl: "data:image/png;base64,AA==",
      },
    ]);
    assert.deepEqual(
      calls.map(({ model, apiKey, baseURL, responseFormat }) => ({
        model,
        apiKey,
        baseURL,
        responseFormat,
      })),
      [
        {
          model: "vision-model",
          apiKey: "vision-key",
          baseURL: "https://vision.invalid/v1",
          responseFormat: "json_schema",
        },
        {
          model: "vision-model",
          apiKey: "vision-key",
          baseURL: "https://vision.invalid/v1",
          responseFormat: "json_schema",
        },
      ],
    );
    assert.equal(calls[0].kwargs.thinking, undefined);
    assert.equal(calls[1].kwargs.thinking, undefined);
  } finally {
    ChatOpenAI.prototype.invoke = original;
    for (const key of Object.keys(values))
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
  }
});

test("专利附图请求实际发送视觉服务地址和视觉密钥", async () => {
  const values = {
    OPENAI_CHAT_MODEL: "deepseek-flash",
    OPENAI_BASE_URL: "https://api.deepseek.com/v1",
    OPENAI_API_KEY: "chat-key",
    OPENAI_VISION_MODEL: "vision-model",
    OPENAI_VISION_URL: "https://vision.invalid/v1",
    OPENAI_VISION_API_KEY: "vision-key",
    AI_STRUCTURED_OUTPUT_MODE: "auto",
  };
  const old = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, values);
  const previousFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async (url, init) => {
    called++;
    assert.equal(String(url), "https://vision.invalid/v1/chat/completions");
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer vision-key",
    );
    const request = JSON.parse(init.body);
    assert.equal(request.model, "vision-model");
    assert.equal(request.messages.at(-1).content[1].type, "image_url");
    return new Response(
      JSON.stringify({
        id: "synthetic",
        object: "chat.completion",
        created: 0,
        model: "vision-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                inventionName: "名称",
                applicationType: "发明",
                technicalField: "领域",
                technicalProblem: "问题",
                technicalSolution: "方案",
                technicalEffect: "效果",
                technicalOverview: "该方案通过限位结构固定组件。",
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  try {
    const {
      analyzePatentContent,
    } = require("../../src/modules/patents/server/services/parse/service.ts");
    await analyzePatentContent(
      {
        title: "名称",
        abstract: "摘要",
        description: "说明",
        claims: "权利要求",
        drawings: "",
        bibliographicData: "",
      },
      [
        {
          name: "图1.png",
          mime: "image/png",
          dataUrl: "data:image/png;base64,AA==",
        },
      ],
    );
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = previousFetch;
    for (const key of Object.keys(values))
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
  }
});
