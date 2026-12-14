require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const adapter = require("../../src/infrastructure/ai/structured-output.ts");
const schema = z.object({ value: z.number() }).strict();

async function configured(values, action) {
  const entries = {
    OPENAI_BASE_URL: "https://api.deepseek.com",
    OPENAI_CHAT_MODEL: "deepseek-v4-flash",
    AI_STRUCTURED_OUTPUT_MODE: "auto",
    AI_TOOL_CALLING_MODE: "auto",
    DEEPSEEK_JSON_THINKING: "auto",
    OPENAI_API_KEY: "synthetic-key",
    OPENAI_STRUCTURED_MODEL: values.OPENAI_CHAT_MODEL || "deepseek-v4-flash",
    OPENAI_STRUCTURED_BASE_URL: "http://mock.invalid/v1",
    OPENAI_STRUCTURED_API_KEY: "synthetic-key",
    AI_VISION_STRUCTURED_OUTPUT_MODE: "auto",
    AI_VISION_MODEL_FAMILY: "auto",
    ...values,
  };
  const previous = Object.fromEntries(
    Object.keys(entries).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, entries);
  try {
    return await action();
  } finally {
    for (const key of Object.keys(entries))
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
  }
}

test("自动识别DeepSeek官方地址和内网模型名，支持手动覆盖协议", async () => {
  await configured({}, () => {
    assert.equal(adapter.usesJsonObject(), true);
    assert.deepEqual(adapter.jsonResponseFormat(schema, "test"), {
      type: "json_object",
    });
    assert.equal(
      adapter.isDeepSeekConfigured({
        baseURL: "http://internal/v1",
        model: "deepseek-v4-flash",
      }),
      true,
    );
    assert.equal(
      adapter.isDeepSeekConfigured({
        baseURL: "https://api.deepseek.com.other.invalid",
        model: "other",
      }),
      false,
    );
  });
  await configured(
    {
      OPENAI_CHAT_MODEL: "internal-alias",
      OPENAI_BASE_URL: "http://internal/v1",
      AI_STRUCTURED_OUTPUT_MODE: "json_object",
    },
    () => assert.equal(adapter.usesJsonObject(), true),
  );
  await configured({ AI_STRUCTURED_OUTPUT_MODE: "json_schema" }, () =>
    assert.equal(
      adapter.jsonResponseFormat(schema, "test").type,
      "json_schema",
    ),
  );
});

test("非DeepSeek模型保留原Schema和工具调用默认行为", async () => {
  await configured(
    {
      OPENAI_CHAT_MODEL: "other-model",
      OPENAI_BASE_URL: "https://other.invalid/v1",
    },
    async () => {
      let called = false;
      const model = {
        withStructuredOutput: () => {
          called = true;
          return { invoke: async () => ({ value: 1 }) };
        },
      };
      assert.equal(
        adapter.jsonResponseFormat(schema, "test").type,
        "json_schema",
      );
      assert.deepEqual(
        await adapter
          .compatibleStructuredOutput(model, schema)
          .invoke("sample"),
        { value: 1 },
      );
      assert.equal(called, true);
    },
  );
});

test("公司deepseek:671b及带仓库前缀的冒号模型名启用兼容层", async () => {
  for (const model of [
    "deepseek:671b",
    "deepseek-r1:671b",
    "company/deepseek:671b",
  ])
    await configured(
      { OPENAI_BASE_URL: "http://internal/v1", OPENAI_CHAT_MODEL: model },
      async () => {
        assert.equal(adapter.isDeepSeekConfigured(), true);
        assert.equal(adapter.usesJsonObject(), true);
        assert.deepEqual(
          adapter.deepSeekJsonModelKwargs(),
          {},
          "内网仍不自动发送思考参数",
        );
        const wire = adapter.compatibleModelFetch(async (_url, init) => {
          const body = JSON.parse(init.body);
          assert.equal(body.response_format.type, "json_object");
          return new Response("{}");
        });
        await wire("http://mock.invalid", {
          body: JSON.stringify({
            messages: [],
            response_format: {
              type: "json_schema",
              json_schema: { schema: {} },
            },
          }),
        });
      },
    );
  assert.equal(
    adapter.isDeepSeekConfigured({
      baseURL: "http://internal/v1",
      model: "deepseekish:27b",
    }),
    false,
  );
});

test("prompt_json通过提示词和本地校验取得结构化结果，不发送格式约束或结构化工具", async () => {
  await configured(
    {
      OPENAI_BASE_URL: "http://internal/v1",
      OPENAI_CHAT_MODEL: "deepseek:671b",
      AI_STRUCTURED_OUTPUT_MODE: "prompt_json",
    },
    async () => {
      assert.equal(adapter.usesJsonObject(), false);
      assert.equal(adapter.jsonResponseFormat(schema, "test"), undefined);
      const model = {
        withStructuredOutput() {
          throw new Error("不应使用结构化工具");
        },
        async invoke(messages, options) {
          assert.match(JSON.stringify(messages), /JSON Schema/);
          assert.equal(options.response_format, undefined);
          return { content: '{"value":3}' };
        },
      };
      assert.deepEqual(
        await adapter
          .compatibleStructuredOutput(model, schema)
          .invoke("sample"),
        { value: 3 },
      );
      await assert.rejects(
        () =>
          adapter
            .compatibleStructuredOutput(
              { invoke: async () => ({ content: '{"value":"bad"}' }) },
              schema,
            )
            .invoke("sample"),
        /结构校验/,
      );
    },
  );
});

test("prompt_json与native工具独立组合：AI SDK不发送response_format，保留工具审批所需的原生参数", async () => {
  await configured(
    {
      OPENAI_BASE_URL: "http://internal/v1",
      OPENAI_CHAT_MODEL: "deepseek:671b",
      AI_STRUCTURED_OUTPUT_MODE: "prompt_json",
      AI_TOOL_CALLING_MODE: "native",
    },
    async () => {
      const wire = adapter.compatibleModelFetch(async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.response_format, undefined);
        assert.equal(body.tools[0].function.strict, true);
        assert.equal(body.tool_choice, "required");
        assert.match(JSON.stringify(body.messages), /value/);
        assert.equal(body.thinking, undefined);
        return new Response("{}");
      });
      await wire("http://mock.invalid", {
        body: JSON.stringify({
          messages: [],
          tools: [
            { type: "function", function: { name: "lookup", strict: true } },
          ],
          tool_choice: "required",
          response_format: {
            type: "json_schema",
            json_schema: { schema: { value: "number" } },
          },
        }),
      });
    },
  );
});

test("Qwen原生模式不继承DeepSeek工具降级，显式兼容工具模式不强改JSON协议", async () => {
  for (const mode of ["native", "compatible"])
    await configured(
      {
        OPENAI_BASE_URL: "http://internal/v1",
        OPENAI_CHAT_MODEL: "qwen3.6-27b",
        AI_STRUCTURED_OUTPUT_MODE: "json_schema",
        AI_TOOL_CALLING_MODE: mode,
      },
      async () => {
        const wire = adapter.compatibleModelFetch(async (_url, init) => {
          const body = JSON.parse(init.body);
          assert.equal(body.response_format.type, "json_schema");
          assert.equal(body.tool_choice.type === "function", mode === "native");
          assert.equal(
            body.tools[0].function.strict,
            mode === "native" ? true : undefined,
          );
          return new Response("{}");
        });
        await wire("http://mock.invalid", {
          body: JSON.stringify({
            messages: [],
            tools: [
              { type: "function", function: { name: "lookup", strict: true } },
            ],
            tool_choice: { type: "function", function: { name: "lookup" } },
            response_format: { type: "json_schema" },
          }),
        });
      },
    );
});

test("真实LangChain及AI SDK在prompt_json/native配置下发送普通文本并保留原生工具参数", async () => {
  await configured(
    {
      OPENAI_BASE_URL: "http://internal/v1",
      OPENAI_CHAT_MODEL: "deepseek:671b",
      AI_STRUCTURED_OUTPUT_MODE: "prompt_json",
      AI_TOOL_CALLING_MODE: "native",
    },
    async () => {
      let calls = 0;
      const fetcher = async (_url, init) => {
        const body = JSON.parse(init.body);
        calls++;
        assert.equal(body.response_format, undefined);
        assert.equal(body.thinking, undefined);
        assert.match(JSON.stringify(body.messages), /value/);
        if (body.tools) {
          assert.equal(body.tools[0].function.strict, true);
          assert.equal(body.tool_choice, "required");
        }
        return new Response(
          JSON.stringify({
            id: "synthetic",
            created: 0,
            model: "deepseek:671b",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: '{"value":7}' },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { headers: { "content-type": "application/json" } },
        );
      };
      const { ChatOpenAI } = require("@langchain/openai");
      const model = new ChatOpenAI({
        modelName: "deepseek:671b",
        apiKey: "synthetic",
        maxRetries: 0,
        configuration: { baseURL: "http://mock.invalid/v1", fetch: fetcher },
      });
      assert.deepEqual(
        await adapter
          .compatibleStructuredOutput(model, schema)
          .invoke("sample"),
        { value: 7 },
      );
      const { createOpenAI } = require("@ai-sdk/openai");
      const provider = createOpenAI({
        apiKey: "synthetic",
        baseURL: "http://mock.invalid/v1",
        fetch: adapter.compatibleModelFetch(fetcher),
      });
      await provider
        .chat("deepseek:671b")
        .doGenerate({
          prompt: [
            { role: "user", content: [{ type: "text", text: "Return JSON" }] },
          ],
          responseFormat: {
            type: "json",
            schema: {
              type: "object",
              properties: { value: { type: "number" } },
              required: ["value"],
              additionalProperties: false,
            },
          },
          tools: [
            {
              type: "function",
              name: "lookup",
              inputSchema: { type: "object", properties: {} },
              strict: true,
            },
          ],
          toolChoice: { type: "required" },
        });
      assert.equal(calls, 2);
    },
  );
});

test("官方JSON任务关闭深度思考，内网默认不发送额外参数且允许显式设置", async () => {
  await configured({}, () =>
    assert.deepEqual(adapter.deepSeekJsonModelKwargs(), {
      thinking: { type: "disabled" },
    }),
  );
  await configured({ OPENAI_BASE_URL: "http://internal/v1" }, () =>
    assert.deepEqual(adapter.deepSeekJsonModelKwargs(), {}),
  );
  await configured(
    {
      OPENAI_BASE_URL: "http://internal/v1",
      OPENAI_CHAT_MODEL: "internal-alias",
      AI_STRUCTURED_OUTPUT_MODE: "json_object",
      DEEPSEEK_JSON_THINKING: "disabled",
    },
    () =>
      assert.deepEqual(adapter.deepSeekJsonModelKwargs(), {
        thinking: { type: "disabled" },
      }),
  );
});

test("内网模型别名可显式启用整个AI SDK的JSON对象兼容模式", async () => {
  await configured(
    {
      OPENAI_BASE_URL: "http://internal/v1",
      OPENAI_CHAT_MODEL: "internal-alias",
      AI_STRUCTURED_OUTPUT_MODE: "json_object",
    },
    async () => {
      const wire = adapter.compatibleModelFetch(async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.response_format.type, "json_object");
        assert.equal(body.thinking, undefined);
        return new Response("{}");
      });
      await wire("http://mock.invalid", {
        body: JSON.stringify({
          messages: [],
          response_format: { type: "json_schema", json_schema: { schema: {} } },
        }),
      });
    },
  );
});

test("DeepSeek结构化调用不用强制工具，带Schema指引并本地验证", async () => {
  await configured({}, async () => {
    const signal = AbortSignal.timeout(1000);
    const fake = {
      invoke: async (messages, options) => {
        assert.match(messages[0][1], /JSON Schema/);
        assert.equal(messages.at(-1)[1], "sample");
        assert.equal(options.signal, signal);
        assert.deepEqual(options.response_format, { type: "json_object" });
        return {
          content: '{"value":2}',
          response_metadata: { finish_reason: "stop" },
        };
      },
    };
    assert.deepEqual(
      await adapter
        .compatibleStructuredOutput(fake, schema)
        .invoke([["human", "sample"]], { signal }),
      { value: 2 },
    );
  });
});

test("空正文、截断、非法JSON和字段不合规不能因HTTP200而通过", () => {
  for (const [response, detail] of [
    [{ content: "" }, "empty_answer"],
    [
      {
        content: '{"value":2}',
        response_metadata: { finish_reason: "length" },
      },
      "truncated_answer",
    ],
    [{ content: "synthetic-private-output" }, "invalid_json"],
    [{ content: '{"value":"synthetic-private-output"}' }, "invalid_schema"],
  ])
    assert.throws(
      () => adapter.parseStructuredResponse(response, schema),
      (error) => {
        assert.equal(error.detail, detail);
        assert.ok(!error.message.includes("synthetic-private-output"));
        return true;
      },
    );
});

test("AI SDK兼容层转换Schema和强制工具参数，但不删除工具定义", async () => {
  await configured({}, async () => {
    const originalBody = {
      model: "deepseek-v4-flash",
      messages: [{ role: "user", content: "sample" }],
      response_format: {
        type: "json_schema",
        json_schema: { schema: { type: "object" } },
      },
      tools: [
        {
          type: "function",
          function: {
            name: "searchPatentsTool",
            strict: true,
            parameters: { type: "object" },
          },
        },
      ],
      tool_choice: {
        type: "function",
        function: { name: "searchPatentsTool" },
      },
    };
    let calls = 0;
    const fetcher = adapter.compatibleModelFetch(async (_url, init) => {
      calls++;
      const sent = JSON.parse(init.body);
      assert.equal(sent.response_format.type, "json_object");
      assert.equal(sent.tool_choice, "auto");
      assert.equal(sent.tools[0].function.strict, undefined);
      assert.equal(sent.tools[0].function.name, "searchPatentsTool");
      assert.match(sent.messages[0].content, /searchPatentsTool/);
      assert.match(sent.messages[0].content, /JSON/);
      return new Response("{}");
    });
    await fetcher("https://test.invalid", {
      body: JSON.stringify(originalBody),
    });
    assert.equal(calls, 1);
    assert.equal(originalBody.tools[0].function.strict, true);
    assert.equal(originalBody.messages.length, 1);
  });
});

test("真实LangChain SDK发送JSON对象请求，不包含tools或json_schema", async () => {
  await configured({}, async () => {
    const { ChatOpenAI } = require("@langchain/openai");
    let requests = 0;
    const model = new ChatOpenAI({
      modelName: "deepseek-v4-flash",
      apiKey: "synthetic-key",
      maxRetries: 0,
      configuration: {
        baseURL: "http://mock.invalid/v1",
        fetch: async (_url, init) => {
          requests++;
          const body = JSON.parse(init.body);
          assert.deepEqual(body.response_format, { type: "json_object" });
          assert.equal(body.tools, undefined);
          assert.equal(body.tool_choice, undefined);
          return new Response(
            JSON.stringify({
              id: "synthetic",
              object: "chat.completion",
              created: 0,
              model: "deepseek-v4-flash",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: '{"value":7}' },
                  finish_reason: "stop",
                },
              ],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
              },
            }),
            { headers: { "content-type": "application/json" } },
          );
        },
      },
    });
    assert.deepEqual(
      await adapter.compatibleStructuredOutput(model, schema).invoke("sample"),
      { value: 7 },
    );
    assert.equal(requests, 1);
  });
});

test("真实AI SDK通过兼容层发送JSON对象并保留普通工具定义", async () => {
  await configured({}, async () => {
    const { createOpenAI } = require("@ai-sdk/openai");
    let calls = 0;
    const provider = createOpenAI({
      apiKey: "synthetic-key",
      baseURL: "http://mock.invalid/v1",
      fetch: adapter.compatibleModelFetch(async (_url, init) => {
        calls++;
        const body = JSON.parse(init.body);
        assert.deepEqual(body.response_format, { type: "json_object" });
        assert.equal(body.tool_choice, "auto");
        assert.equal(body.tools[0].function.strict, undefined);
        return new Response(
          JSON.stringify({
            id: "synthetic",
            created: 0,
            model: "deepseek-v4-flash",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: '{"value":3}' },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }),
    });
    await provider.chat("deepseek-v4-flash").doGenerate({
      prompt: [
        { role: "user", content: [{ type: "text", text: "Return JSON" }] },
      ],
      responseFormat: {
        type: "json",
        schema: {
          type: "object",
          properties: { value: { type: "number" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
      tools: [
        {
          type: "function",
          name: "submit",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
      ],
      toolChoice: { type: "tool", toolName: "submit" },
    });
    assert.equal(calls, 1);
  });
});

test("专利解析、关键词、分组和报告初筛使用DeepSeek兼容格式", async () => {
  await configured({}, async () => {
    const { ChatOpenAI } = require("@langchain/openai");
    const original = ChatOpenAI.prototype.invoke;
    let proseProtocol = false;
    let result,
      calls = 0;
    ChatOpenAI.prototype.invoke = async (_input, options) => {
      calls++;
      assert.match(
        typeof _input === "string" ? _input : JSON.stringify(_input),
        /json/i,
        "DeepSeek JSON对象模式要求提示词明确包含JSON",
      );
      if (proseProtocol) assert.equal(options.response_format, undefined);
      else {
        assert.equal(options.response_format.type, "json_object");
        assert.equal(options.response_format.json_schema, undefined);
      }
      return {
        content: JSON.stringify(
          Array.isArray(result) ? result.shift() : result,
        ),
        response_metadata: { finish_reason: "stop" },
      };
    };
    try {
      const patent = require("../../src/modules/patents/server/services/parse/service.ts");
      result = {
        inventionName: "电池温控装置",
        applicationType: "发明",
        technicalField: "电池",
        technicalProblem: "低温预热",
        technicalSolution: "温度传感器连接控制器",
        technicalOverview: "利用温度传感器和控制器完成电池温控。",
        technicalEffect: "改善预热控制",
      };
      const analysis = await patent.analyzePatentContent({
        title: "电池温控装置",
        abstract: "温度传感器连接控制器",
        description: "",
        claims: "",
        drawings: "",
        bibliographicData: "",
      });
      assert.equal(analysis.inventionName, "电池温控装置");
      const parser = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
      result = {
        keywords: [
          {
            term: "温度传感器",
            source: "technicalSolution",
            kind: "COMPONENT",
          },
        ],
      };
      assert.deepEqual(
        await parser.extractDisclosureSearchKeywords({
          inventionName: "电池",
          technicalSolution: "温度传感器连接控制器",
          protectionPoints: "",
        }),
        ["温度传感器"],
      );
      result = {
        keywordGroups: [{ keywords: ["温度传感器"], operator: "AND" }],
      };
      const grouping = require("../../src/modules/patent-search/server/search-strategy/keyword-grouping.ts");
      assert.equal(
        (
          await grouping.groupSearchKeywords(
            { selectedKeywords: ["温度传感器"], selectedIpcCodes: [] },
            AbortSignal.timeout(1000),
          )
        ).keywordGroups.length,
        1,
      );
      result = {
        documents: [
          {
            id: "ref1",
            proceed: true,
            reason: "具有温控结构",
            matchedFeatureIds: [],
          },
        ],
      };
      const report = require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
      assert.equal(
        (
          await report.screenCandidateDocuments("温度传感器连接控制器", [
            { id: "ref1", abstract: "电池温控结构" },
          ])
        )[0].proceed,
        true,
      );
      const core =
        "温度传感器连接控制器，当温度低于5℃时启动加热器，达到10℃后停止加热。".repeat(
          3,
        );
      result = {
        inventionName: [],
        technicalField: [],
        backgroundTechnology: [],
        technicalProblem: [],
        technicalSolution: [{ from: 1, to: 3 }],
        protectionPoints: [],
        beneficialEffects: [],
      };
      assert.equal(
        (await parser.parseDisclosureText(core, { extractKeywords: false }))
          .technicalSolution,
        core,
      );
      const {
        initialState,
      } = require("../../src/modules/disclosure/contracts.ts");
      const state = initialState();
      state.sources = [
        { id: "synthetic-material", label: "synthetic.docx", text: core },
      ];
      result = {
        basicInfo: {
          inventionName: "",
          contactPerson: "",
          applicationType: "",
          technicalField: "",
        },
        technicalSolutionRanges: [{ from: 1, to: 3 }],
        chapterRanges: {
          techBackground: [],
          beneficialEffects: [],
          protectionPoints: [],
        },
      };
      const organizer = require("../../src/modules/disclosure/server/services/material-organization/service.ts");
      assert.equal(
        (
          await organizer.organizeDisclosureMaterials({
            state,
            instruction: "只提取原文",
          })
        ).technicalSolutionQuotes[0].quote,
        core,
      );
      result = [
        {
          approved: true,
          issues: [],
          paragraphs: [{ text: "有助于改善电池温度控制。" }],
        },
        { blockingIssues: [], onlyCosmetic: true, confirmedImprovement: null, quantityChecks: [] },
      ];
      const optimizer = require("../../src/modules/disclosure/server/services/section-optimization/service.ts");
      proseProtocol = true;
      assert.match(
        await optimizer.optimizeDisclosureSection({
          section: "beneficialEffects",
          userDraft: "改善电池温度控制。",
          technicalSolution: core,
        }),
        /改善电池温度控制/,
      );
      assert.equal(calls, 8);
    } finally {
      ChatOpenAI.prototype.invoke = original;
    }
  });
});
