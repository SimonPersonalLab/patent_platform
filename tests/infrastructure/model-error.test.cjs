require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  diagnoseModelFailure,
} = require("../../src/infrastructure/ai/model-error.ts");

for (const [error, code, fragment] of [
  [
    {
      statusCode: 400,
      message:
        '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser',
    },
    "model_tool_calling_rejected",
    /工具调用/,
  ],
  [
    { status: 422, responseBody: '{"detail":"unsupported stream_options"}' },
    "model_parameter_rejected",
    /stream_options/,
  ],
  [
    { status: 400, message: "response_format json_schema unsupported" },
    "model_parameter_rejected",
    /response_format/,
  ],
  [{ statusCode: 401 }, "model_authentication_failed", /鉴权/],
  [{ statusCode: 429 }, "model_rate_limited", /限流/],
  [{ statusCode: 504 }, "model_timeout", /超时/],
  [{ statusCode: 503 }, "model_service_unavailable", /网关/],
  [{ name: "TimeoutError" }, "model_timeout", /超时/],
  [
    { statusCode: 404, message: "model does not exist" },
    "model_unavailable",
    /模型不存在/,
  ],
  [
    { statusCode: 400, message: "maximum context length exceeded" },
    "model_context_exceeded",
    /上下文长度/,
  ],
  [
    { name: "AI_InvalidToolInputError" },
    "model_tool_output_invalid",
    /参数无效/,
  ],
  [{ name: "AI_TypeValidationError" }, "model_response_invalid", /流式格式/],
]) {
  test(`模型错误识别：${code} ${fragment}`, () => {
    const result = diagnoseModelFailure({
      name: "AI_RetryError",
      errors: [{ cause: error }],
    });
    assert.equal(result.code, code);
    assert.match(result.message, fragment);
  });
}

test("错误分类不回显密钥、地址、业务原文及工具名，且能处理循环cause", () => {
  const error = {
    statusCode: 400,
    message:
      "tool_choice unsupported private-secret https://internal.example 用户原始技术方案 queryQaPatentsTool",
  };
  error.cause = error;
  const result = diagnoseModelFailure(error);
  assert.equal(result.code, "model_tool_calling_rejected");
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-secret|internal.example|原始技术方案|queryQaPatentsTool/,
  );
});

test("数据库及未知业务错误不会被强行归为模型参数错误", () => {
  assert.equal(
    diagnoseModelFailure({
      code: "28P01",
      message: "password authentication failed for user",
    }),
    undefined,
  );
  assert.equal(diagnoseModelFailure(new Error("任务不存在")), undefined);
});
