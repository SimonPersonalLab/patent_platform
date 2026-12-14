require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createOpenAI } = require("@ai-sdk/openai");
const {
  compatibleModelFetch,
} = require("../../src/infrastructure/ai/structured-output.ts");

test("千问流式工具请求将分散的系统指令合并到开头，保留对话和工具调用顺序", async () => {
  const messages = [
    { role: "system", content: "智能体规则" },
    { role: "user", content: "此前的问题" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "lookup", arguments: "{}" },
        },
      ],
    },
    { role: "tool", tool_call_id: "call-1", content: "工具结果" },
    { role: "system", content: "当前任务和证据" },
    { role: "user", content: "当前问题" },
  ];
  const fetcher = compatibleModelFetch(async (_url, init) => {
    const sent = JSON.parse(init.body);
    assert.equal(sent.messages[0].content, "智能体规则\n\n当前任务和证据");
    assert.deepEqual(
      sent.messages.slice(1),
      messages.filter((item) => item.role !== "system"),
    );
    assert.equal(sent.stream, true);
    assert.equal(sent.tool_choice, "auto");
    return new Response("ok");
  });
  const response = await fetcher("http://mock.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: "qwen3.6-27b",
      messages,
      stream: true,
      tool_choice: "auto",
    }),
  });
  assert.equal(await response.text(), "ok");
});

test("真实 AI SDK 的千问请求可通过仅接受首条系统消息的模拟服务", async () => {
  let requests = 0;
  const provider = createOpenAI({
    apiKey: "synthetic-key",
    baseURL: "http://mock.invalid/v1",
    fetch: compatibleModelFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests++;
      if (
        body.messages.some(
          (message, index) => message.role === "system" && index !== 0,
        )
      )
        return new Response(
          JSON.stringify({
            error: { message: "System message must be at the beginning" },
          }),
          { status: 400 },
        );
      assert.equal(body.messages[0].content, "系统规则\n\n当前任务");
      assert.equal(body.messages[1].content, "问题");
      return new Response(
        JSON.stringify({
          id: "synthetic",
          object: "chat.completion",
          created: 0,
          model: "qwen3.6-27b",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "回答" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }),
  });
  await provider.chat("qwen3.6-27b").doGenerate({
    prompt: [
      { role: "system", content: "系统规则" },
      { role: "user", content: [{ type: "text", text: "问题" }] },
      { role: "system", content: "当前任务" },
    ],
  });
  assert.equal(requests, 1);
});

test("千问单条首位系统消息及其他模型的原始请求保持不变", async () => {
  for (const model of ["qwen3.6-27b", "other-model"]) {
    const messages = model.startsWith("qwen")
      ? [
          { role: "system", content: "规则" },
          { role: "user", content: "问题" },
        ]
      : [
          { role: "user", content: "问题" },
          { role: "system", content: "规则" },
        ];
    const fetcher = compatibleModelFetch(async (_url, init) => {
      assert.deepEqual(JSON.parse(init.body).messages, messages);
      return new Response("ok");
    });
    await fetcher("http://mock.invalid", {
      body: JSON.stringify({ model, messages }),
    });
  }
});
