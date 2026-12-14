const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  makeProbe,
  inspectResponse,
  runProbe,
  summarizeProbes,
} = require("../../tools/strategy-diagnostics/model-compatibility.cjs");
const answer = { technicalSolutionRanges: [{ from: 2, to: 2 }] };
const config = {
  endpoint: "http://test.invalid/v1/chat/completions",
  model: "synthetic-model",
  apiKey: "private-test-token",
};
const reply = (content, extra = {}) => ({
  choices: [{ finish_reason: "stop", message: { content, ...extra } }],
});
const response = (body, status = 200, type = "application/json") =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": type },
  });

test("四种请求模式独立构造，不读业务材料且无自动重试参数", () => {
  const plain = makeProbe("plain-json", "test-model");
  assert.equal(plain.response_format, undefined);
  assert.equal(plain.tools, undefined);
  assert.equal(plain.stream, false);
  assert.equal(
    makeProbe("json-object", "test-model").response_format.type,
    "json_object",
  );
  assert.equal(
    makeProbe("json-schema", "test-model").response_format.json_schema.strict,
    true,
  );
  assert.equal(
    makeProbe("tool-calling", "test-model").tool_choice.function.name,
    "extract_material_ranges",
  );
});

test("输入类型与工具选择分开检测，普通工具不携带strict标志", () => {
  const minimal = makeProbe("minimal-json", "test");
  assert.deepEqual(Object.keys(minimal).sort(), ["messages", "model"]);
  assert.equal(
    makeProbe("text-content", "test").messages[1].content[0].type,
    "text",
  );
  const image = makeProbe("image-input", "test");
  assert.match(
    image.messages[1].content[1].image_url.url,
    /^data:image\/png;base64,/,
  );
  assert.doesNotMatch(image.messages[1].content[0].text, /blue|red|green/);
  for (const [mode, choice] of [
    ["tool-auto", "auto"],
    ["stream-tool-auto", "auto"],
    ["stream-tool-required", "required"],
  ]) {
    const body = makeProbe(mode, "test");
    assert.equal(body.tool_choice, choice);
    assert.equal(body.tools[0].function.strict, undefined);
    assert.equal(body.stream, mode.startsWith("stream-"));
  }
  assert.equal(
    makeProbe("stream-tool-named", "test").tool_choice.function.name,
    "extract_material_ranges",
  );
});

test("图片模式核验真实颜色顺序，接受请求不等于识图成功", () => {
  assert.equal(
    inspectResponse(reply('{"colors":["blue","red","green"]}'), "image-input")
      .reason,
    "validated",
  );
  assert.equal(
    inspectResponse(reply('{"colors":["red","green","blue"]}'), "image-input")
      .reason,
    "image_answer_mismatch",
  );
});

function eventStream(events, bytesPerChunk = 17) {
  const bytes = new TextEncoder().encode(
    events
      .map(
        (event) =>
          `data: ${typeof event === "string" ? event : JSON.stringify(event)}\r\n\r\n`,
      )
      .join(""),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += bytesPerChunk)
          controller.enqueue(bytes.slice(offset, offset + bytesPerChunk));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("流式文本可拼接跨字节的中文及JSON，并单独记录首token时间", async () => {
  const result = await runProbe({
    mode: "stream-json",
    config,
    fetchImpl: async () =>
      eventStream(
        [
          { choices: [{ delta: { role: "assistant" } }] },
          { choices: [{ delta: { reasoning_content: "模拟推理" } }] },
          {
            choices: [
              { delta: { content: JSON.stringify(answer).slice(0, 15) } },
            ],
          },
          {
            choices: [
              {
                delta: { content: JSON.stringify(answer).slice(15) },
                finish_reason: "stop",
              },
            ],
          },
          { choices: [], usage: { total_tokens: 40, private: "secret" } },
          "[DONE]",
        ],
        1,
      ),
  });
  assert.equal(result.status, "passed");
  assert.ok(result.firstTokenMs >= 0);
  assert.equal(result.reasoningCharacters, 4);
  assert.equal(result.usage.total_tokens, 40);
  assert.equal(result.doneSeen, true);
  assert.doesNotMatch(
    JSON.stringify(result),
    /模拟推理|technicalSolutionRanges|secret/,
  );
});

for (const mode of [
  "stream-tool-auto",
  "stream-tool-required",
  "stream-tool-named",
]) {
  test(`${mode} 拼接工具名和参数片段后核验工具调用`, async () => {
    const result = await runProbe({
      mode,
      config,
      fetchImpl: async () =>
        eventStream([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      type: "function",
                      function: {
                        name: "extract_material_",
                        arguments: '{"technicalSolutionRanges":',
                      },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: {
                        name: "ranges",
                        arguments: '[{"from":2,"to":2}]}',
                      },
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          "[DONE]",
        ]),
    });
    assert.equal(result.reason, "validated");
    assert.equal(result.toolCallCount, 1);
  });
}

test("流式响应提前断开、损坏、返回普通JSON时分别报告", async () => {
  for (const [fetchImpl, expected] of [
    [
      async () =>
        eventStream([
          { choices: [{ delta: { content: JSON.stringify(answer) } }] },
        ]),
      "incomplete_stream",
    ],
    [async () => eventStream(["{broken"]), "invalid_stream"],
    [async () => eventStream([{ choices: "invalid" }]), "invalid_stream"],
    [
      async () => response(reply(JSON.stringify(answer))),
      "stream_not_supported",
    ],
    [
      async () =>
        eventStream([
          { error: { message: "tool_choice unsupported private-test-token" } },
        ]),
      "request_parameter_rejected",
    ],
  ]) {
    const result = await runProbe({ mode: "stream-json", config, fetchImpl });
    assert.equal(result.status, "failed");
    assert.equal(result.reason, expected);
    assert.doesNotMatch(JSON.stringify(result), /private-test-token|broken/);
  }
});

test("诊断结论区分自动工具与强制工具，并指出20秒业务期限", () => {
  const findings = summarizeProbes([
    { mode: "plain-json", status: "passed", ms: 21000 },
    { mode: "tool-auto", status: "passed" },
    { mode: "tool-calling", status: "failed" },
    { mode: "stream-tool-auto", status: "passed" },
    { mode: "stream-tool-required", status: "failed" },
  ]).join("\n");
  assert.match(findings, /不能将严格模式失败解释为完全不支持工具/);
  assert.match(findings, /工具选择要求存在差异/);
  assert.match(findings, /20秒/);
});

test("格式与原文编号必须通过核验，不能将其他正文当作成功", () => {
  assert.equal(
    inspectResponse(reply(JSON.stringify(answer)), "plain-json").reason,
    "validated",
  );
  assert.equal(
    inspectResponse(
      reply("```json\n" + JSON.stringify(answer) + "\n```"),
      "plain-json",
    ).markdownFence,
    true,
  );
  assert.equal(
    inspectResponse(reply("介绍电池方案"), "json-schema").reason,
    "invalid_json",
  );
  assert.equal(
    inspectResponse(
      reply(JSON.stringify({ technicalSolutionRanges: [{ from: 1, to: 1 }] })),
      "json-schema",
    ).reason,
    "schema_or_source_mismatch",
  );
  assert.equal(
    inspectResponse(reply(JSON.stringify(answer)), "tool-calling").reason,
    "missing_tool_call",
  );
  assert.equal(
    inspectResponse(
      reply(null, {
        tool_calls: [
          {
            type: "function",
            function: {
              name: "extract_material_ranges",
              arguments: JSON.stringify(answer),
            },
          },
        ],
      }),
      "tool-calling",
    ).reason,
    "validated",
  );
});

test("推理内容与最终正文区分，截断不判成功", () => {
  const empty = {
    choices: [
      {
        finish_reason: "length",
        message: { content: "", reasoning_content: "模拟思考内容" },
      },
    ],
  };
  const result = inspectResponse(empty, "plain-json");
  assert.equal(result.reason, "token_limit_no_answer");
  assert.equal(result.reasoningCharacters, 6);
  assert.equal(
    inspectResponse(
      {
        choices: [
          {
            finish_reason: "length",
            message: { content: JSON.stringify(answer) },
          },
        ],
      },
      "plain-json",
    ).reason,
    "token_limit",
  );
});

test("记录接口耗时和数量，报告不包含密钥、响应正文或错误原文", async () => {
  let calls = 0;
  const result = await runProbe({
    mode: "json-schema",
    config,
    fetchImpl: async (_url, options) => {
      calls++;
      assert.equal(options.headers.Authorization, "Bearer private-test-token");
      return response({
        ...reply(JSON.stringify(answer)),
        usage: {
          prompt_tokens: 20,
          completion_tokens: 10,
          total_tokens: 30,
          secret: "private-test-token",
        },
      });
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, "passed");
  assert.equal(result.httpStatus, 200);
  assert.equal(result.usage.total_tokens, 30);
  assert.ok(result.ms >= 0);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-test-token|technicalSolutionRanges|test.invalid/,
  );
});

test("429、HTML、参数拒绝和鉴权失败分别分类，不回显服务错误内容", async () => {
  for (const [status, payload, type, expected] of [
    [
      429,
      { error: { message: "private-test-token" } },
      "application/json",
      "rate_limit",
    ],
    [
      401,
      { error: { message: "private-test-token" } },
      "application/json",
      "authentication",
    ],
    [
      400,
      { error: { message: "response_format unsupported private-test-token" } },
      "application/json",
      "request_parameter_rejected",
    ],
    [
      200,
      "<html>private-test-token</html>",
      "text/html",
      "html_instead_of_json",
    ],
  ]) {
    const result = await runProbe({
      mode: "json-schema",
      config,
      fetchImpl: async () => response(payload, status, type),
    });
    assert.equal(result.status, "failed");
    assert.equal(result.reason, expected);
    assert.doesNotMatch(JSON.stringify(result), /private-test-token/);
  }
});

test("接口忽略取消时也按期限结束，晚到结果不能改变报告", async () => {
  let requestSignal, release;
  const result = await runProbe({
    mode: "plain-json",
    config,
    timeoutMs: 15,
    fetchImpl: (_url, options) => {
      requestSignal = options.signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  assert.equal(result.reason, "timeout");
  assert.equal(requestSignal.aborted, true);
  assert.equal(result.httpStatus, undefined);
  release(response(reply(JSON.stringify(answer))));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result.status, "failed");
  assert.equal(result.httpStatus, undefined);
});
