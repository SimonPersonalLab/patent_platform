require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
const material = require("../../src/modules/disclosure/server/material-parser.ts");
const { parseDisclosureFile } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const { parseUploadedPatentFile } = require("../../src/modules/patents/server/services/uploaded-patent/service.ts");

const text = "发明名称：电池温度控制装置\n技术方案：控制器获取电池温度，并根据温度调节冷却支路中的阀门开度，以改善电池运行状态。该控制器与温度传感器连接，冷却支路连接液冷板。\n技术保护点：控制器依据电池温度调节对应冷却支路中的阀门开度。";
function recognized(value = text) {
  return { text: value, totalPages: 1, warnings: [], sourceBlocks: [
    { id: "P1", text: value, page: 1, locator: "第1页文字转录", origin: "vision_transcription" },
  ] };
}

test("Word各入口默认直接读取，PDF保留页面识别", async t => {
  const calls = [];
  const direct = { text, sourceBlocks: [{ id: "S1", text, locator: "正文", origin: "native_text" }], warnings: [], sourceLimitations: ["正文直接读取"] };
  t.mock.method(require("../../src/modules/disclosure/server/services/disclosure-parse/legacy-doc-parser.ts"), "extractDirectDoc", async () => direct);
  t.mock.method(require("../../src/modules/disclosure/server/services/disclosure-parse/docx-direct-parser.ts"), "extractDirectDocx", async () => direct);
  t.mock.method(visual, "extractMultimodalDisclosure", async input => {
    calls.push(input.fileName);
    return recognized();
  });
  for (const extension of ["doc", "docx", "pdf"]) {
    const input = { fileName: `材料.${extension}`, buffer: Buffer.from("document") };
    assert.equal(await material.extractDisclosureMaterial(input), text);
    const writing = await material.extractDisclosureWritingMaterial(input);
    assert.match(writing.text, /冷却支路/);
    const parsed = await parseDisclosureFile({ ...input, multimodal: false, purpose: "search", extractKeywords: false });
    assert.equal(parsed.parseMode, extension === "pdf" ? "multimodal" : "text");
    assert.equal(parsed.pageCount, extension === "pdf" ? 1 : undefined);
    assert.equal(parsed.sourceBlocks[0].origin, extension === "pdf" ? "vision_transcription" : "native_text");
  }
  for (const extension of ["docx", "pdf"]) {
    const reference = await parseUploadedPatentFile({ id: "11111111-1111-4111-8111-111111111111", fileName: `参考文献.${extension}`, buffer: Buffer.from("document") });
    assert.match(reference.description, /冷却支路/);
  }
  assert.equal(calls.length, 4);
});

test("模型识别的表格恢复为可编辑表格，普通正文中的竖线不被误转换", async t => {
  t.mock.method(visual, "extractMultimodalDisclosure", async () => recognized(
    "有益效果（示例数据）\n|指标|现有技术|本发明|\n|---|---|---|\n|温度|35℃|30℃|\n\n技术方案：条件 A | B 保持原文。",
  ));
  const result = await material.extractDisclosureWritingMaterial({ fileName: "表格.pdf", buffer: Buffer.from("document") });
  assert.equal(result.tables.length, 1);
  assert.match(result.text, /交底书附表-/);
  assert.match(result.text, /A \| B/);
  const cells = result.tables[0].rows[1].cells;
  assert.equal(cells[1].paragraphs[0].runs[0].text, "35℃");
  assert.equal(cells[2].paragraphs[0].runs[0].text, "30℃");
});

test("PDF视觉失败时保留失败页码，不能伪装为完整读取", async t => {
  t.mock.method(visual, "extractMultimodalDisclosure", async () => { throw new Error("第 2 页多模态解析失败"); });
  const input = { fileName: "文献.pdf", buffer: Buffer.from("document") };
  await assert.rejects(material.extractDisclosureMaterial(input), /第 2 页/);
  await assert.rejects(material.extractDisclosureWritingMaterial(input), /第 2 页/);
  await assert.rejects(parseDisclosureFile(input), /第 2 页/);
  await assert.rejects(parseUploadedPatentFile({ ...input, id: "11111111-1111-4111-8111-111111111111" }), error => error.status === 422 && /第 2 页/.test(error.message));
});
