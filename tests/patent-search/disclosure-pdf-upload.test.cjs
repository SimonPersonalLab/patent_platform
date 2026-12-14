require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PDFDocument } = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const {
  parseDisclosureFile,
  DisclosureParseInputError,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");

async function makePdf(lines) {
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  const font = await document.embedFont(
    fs.readFileSync("assets/fonts/NotoSerifSC-Regular.ttf"),
    { subset: true },
  );
  const page = document.addPage([800, 900]);
  for (let i = 0; i < lines.length; i++)
    page.drawText(lines[i], { x: 30, y: 840 - i * 32, size: 12, font });
  return Buffer.from(await document.save());
}

function mockVision(t, blocks) {
  const { ChatOpenAI } = require("@langchain/openai");
  for (const [key, value] of Object.entries({ OPENAI_VISION_MODEL: "vision-test", OPENAI_VISION_API_KEY: "test-key" })) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  return t.mock.method(ChatOpenAI.prototype, "invoke", async function(messages) {
    assert.equal(this.model, "vision-test");
    assert.ok(messages[1].content.some(block => block.type === "image_url"));
    return { content: JSON.stringify({ blocks, nativeTextUsable: false, unreadable: false }), response_metadata: { finish_reason: "stop" } };
  });
}

test("真实文字层PDF也经视觉模型读取，再按交底书识别方案", async t => {
  const invoke = mockVision(t, [{ kind: "text", text: "发明名称：电池温度控制系统\n技术方案：电池模组设置温度传感器，传感器连接控制器和加热器。控制器在温度低于设定阈值时启动加热器，温度达到目标值后停止。通过检测电池温度和控制加热功率，改善低温环境下的预热效果。\n技术保护点：温度传感器连接控制器并依据阈值控制加热器。" }]);
  const file = await makePdf([
    "发明名称：电池温度控制系统",
    "技术领域：电池热管理领域。",
    "技术方案：电池模组设置温度传感器，传感器连接控制器和加热器。",
    "控制器在温度低于设定阈值时启动加热器，温度达到目标值后停止。",
    "通过检测电池温度和控制加热功率，改善低温环境下的预热效果。",
    "技术保护点：温度传感器连接控制器并依据阈值控制加热器。",
  ]);
  const result = await parseDisclosureFile({
    fileName: "材料.PDF",
    buffer: file,
    extractKeywords: false,
    purpose: "search",
    cacheScope: `synthetic-pdf-${crypto.randomUUID()}`,
  });
  assert.match(result.inventionName, /电池温度控制系统/);
  assert.match(result.technicalSolution, /温度传感器/);
  assert.match(result.protectionPoints, /加热器/);
  assert.equal(result.parseMode, "multimodal");
  assert.equal(invoke.mock.callCount(), 1);
});

test("损坏、空白PDF和超限文件返回错误，空白页由视觉模型确认", async t => {
  const invoke = mockVision(t, []);
  await assert.rejects(
    () =>
      parseDisclosureFile({
        fileName: "bad.pdf",
        buffer: Buffer.from("not-a-pdf"),
      }),
    (error) =>
      error instanceof DisclosureParseInputError &&
      error.status === 422 &&
      /有效.*PDF/.test(error.message),
  );
  const scanned = await makePdf([]);
  await assert.rejects(
    () => parseDisclosureFile({ fileName: "scanned.pdf", buffer: scanned }),
    (error) =>
      error instanceof DisclosureParseInputError &&
      error.status === 422 &&
      /足够文本/.test(error.message),
  );
  assert.equal(invoke.mock.callCount(), 1);
  await assert.rejects(
    () =>
      parseDisclosureFile({
        fileName: "large.pdf",
        buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
      }),
    (error) =>
      error instanceof DisclosureParseInputError && error.status === 413,
  );
});
