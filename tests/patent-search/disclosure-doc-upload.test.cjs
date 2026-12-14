require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const WordExtractor = require("word-extractor");
const { extractLegacyDocText, parseDisclosureFile } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const { extractDisclosureMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");

const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
const body = "发明名称：电池温控装置\n技术方案：控制器获取电池温度，并根据温度调节冷却支路中的阀门开度，以改善电池运行状态。该控制器与温度传感器连接，冷却支路连接液冷板。\n技术保护点：控制器依据电池温度调节对应冷却支路中的阀门开度。";

test("DOC 上传解析正文及文本框，并沿用交底书结构化解析", async () => {
  const original = WordExtractor.prototype.extract;
  WordExtractor.prototype.extract = async buffer => {
    assert.deepEqual(buffer, ole);
    return { getBody: () => body, getTextboxes: () => "补充文本框" };
  };
  try {
    const text = await extractLegacyDocText(ole);
    assert.match(text, /补充文本框/);
    const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
    const originalVisual = visual.extractMultimodalDisclosure;
    let calls = 0;
    visual.extractMultimodalDisclosure = async input => {
      calls++; assert.deepEqual(input.buffer, ole);
      return { text: body, sourceBlocks: [{ id: "P1", text: body, locator: "第1页", page: 1, origin: "vision_transcription" }], totalPages: 1, warnings: [] };
    };
    try {
      assert.equal(await extractDisclosureMaterial({ fileName: "交底书.DOC", buffer: ole }), body + "\n补充文本框");
      const parsed = await parseDisclosureFile({ fileName: "交底书.doc", buffer: ole, purpose: "search", extractKeywords: false });
      assert.ok(parsed.technicalSolution.includes("冷却支路"));
      assert.equal(parsed.parseMode, "text"); assert.equal(calls, 0);
    } finally { visual.extractMultimodalDisclosure = originalVisual; }
  } finally { WordExtractor.prototype.extract = original; }
});

test("DOC 格式错误、损坏或加密内容返回清晰错误", async () => {
  await assert.rejects(extractLegacyDocText(Buffer.from("不是DOC")), /不是有效的 DOC/);
  const original = WordExtractor.prototype.extract;
  WordExtractor.prototype.extract = async () => { throw new Error("invalid"); };
  try { await assert.rejects(extractLegacyDocText(ole), /损坏、未加密/); }
  finally { WordExtractor.prototype.extract = original; }
});
