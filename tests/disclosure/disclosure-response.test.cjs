require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  readDisclosureResponse,
} = require("../../src/modules/disclosure/client/response.ts");

test("服务器返回纯文本 500 时提示服务故障，不泄露原始错误内容", async () => {
  await assert.rejects(
    readDisclosureResponse(
      new Response("Internal Server Error: private-details", { status: 500 }),
    ),
    (error) =>
      /HTTP 500/.test(error.message) &&
      !error.message.includes("private-details") &&
      !error.message.includes("Unexpected token"),
  );
});

test("正常 JSON、业务错误和格式错误分别处理", async () => {
  assert.deepEqual(await readDisclosureResponse(Response.json({ items: [] })), {
    items: [],
  });
  await assert.rejects(
    readDisclosureResponse(
      Response.json({ error: "交底书不存在" }, { status: 404 }),
    ),
    /交底书不存在/,
  );
  await assert.rejects(
    readDisclosureResponse(new Response("invalid", { status: 200 })),
    /数据格式异常/,
  );
  await assert.rejects(
    readDisclosureResponse(Response.json(null)),
    /数据格式异常/,
  );
});
