require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  withVisualRetry,
  describeVisualError,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/visual-retry.ts");
const {
  extractMultimodalDisclosure,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");

test("超时、限流、无效JSON最多补做一次；配置和整体超时不重试", async () => {
  for (const error of [
    new Error("request timeout"),
    Object.assign(new Error("limited"), { status: 429 }),
    new Error("invalid_json"),
  ]) {
    let calls = 0;
    const flags = [];
    assert.equal(
      await withVisualRetry(async (retry) => {
        flags.push(retry);
        if (++calls === 1) throw error;
        return "ok";
      }),
      "ok",
    );
    assert.deepEqual(flags, [false, true]);
  }
  for (const error of [
    Object.assign(new Error("auth"), { status: 401 }),
    Object.assign(new Error("timeout"), { deadlineScope: "overall" }),
    new Error(
      "Could not parse response content as the length limit was reached",
    ),
  ]) {
    let calls = 0;
    await assert.rejects(
      withVisualRetry(async () => {
        calls++;
        throw error;
      }),
    );
    assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(
    withVisualRetry(async () => {
      calls++;
      throw new Error("timeout");
    }),
  );
  assert.equal(calls, 2);
});

test("错误分类明确区分截断、超时和鉴权，不暴露原始响应", () => {
  assert.match(
    describeVisualError(
      new Error(
        "Could not parse response content as the length limit was reached",
      ),
    ),
    /输出达到长度上限/,
  );
  assert.match(
    describeVisualError(
      Object.assign(new Error("secret should not be shown"), { status: 401 }),
    ),
    /认证或权限/,
  );
  assert.match(
    describeVisualError(
      Object.assign(new Error("bad request"), { status: 400 }),
    ),
    /参数配置/,
  );
});

test("页面补充识别保留失败页原生文字与成功页图示，警告明确未完成范围", async () => {
  const nativeText = "控制器根据温度检测结果调节冷却支路阀门。".repeat(8);
  const result = await extractMultimodalDisclosure(
    { fileName: "图.docx", buffer: Buffer.from("fixture"), allowPartial: true },
    {
      render: async () =>
        [1, 2].map((page) => ({
          page,
          data: Buffer.from("image"),
          mime: "image/jpeg",
          nativeText,
        })),
      recognize: async (p) => {
        if (p.page === 1) throw new Error("timeout");
        return {
          blocks: [{ kind: "figure", text: "传感器→控制器→阀门" }],
          unreadable: false,
          nativeTextUsable: true,
        };
      },
    },
  );
  assert.ok(
    result.sourceBlocks.some((b) => b.page === 1 && b.text === nativeText),
  );
  assert.ok(
    result.sourceBlocks.some(
      (b) => b.page === 2 && b.origin === "vision_observation",
    ),
  );
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /第 1 页视觉识别未完成.*超时/);
  assert.ok(!result.warnings[0].includes("已在识别文本中标记"));
});
