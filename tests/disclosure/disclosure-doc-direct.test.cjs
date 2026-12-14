require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extractDirectDoc } = require("../../src/modules/disclosure/server/services/disclosure-parse/legacy-doc-parser.ts");
const { readDocDrawingAssets, extractLegacyDocAssets } = require("../../src/modules/disclosure/server/services/disclosure-parse/legacy-doc-assets.ts");
const { extractLegacyDocText, parseDisclosureFile } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const renderer = require("../../src/modules/disclosure/server/services/disclosure-parse/page-renderer.ts");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const body = "发明名称：电池温控装置\r技术方案：控制器获取电池温度，并根据温度调节冷却支路中的阀门开度，以改善电池运行状态。该控制器与温度传感器连接，冷却支路连接液冷板。\r技术保护点：控制器依据电池温度调节对应冷却支路中的阀门开度。\r";

test("专利解析与报告补充文献可读取真实DOC二进制，不依赖Office转换", async t => {
  const { extractDisclosureMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");
  const { parseUploadedPatentFile } = require("../../src/modules/patents/server/services/uploaded-patent/service.ts");
  t.mock.method(renderer, "renderDisclosurePages", () => { throw new Error("DOC正文不应触发Office转换"); });
  const buffer = ole(streams());
  const text = await extractDisclosureMaterial({ fileName: "温控装置.DOC", buffer });
  assert.match(text, /控制器获取电池温度/);
  const id = require("node:crypto").randomUUID();
  const result = await parseUploadedPatentFile({ id, fileName: "温控装置.DOC", buffer });
  assert.equal(result.id, id);
  assert.match(result.description, /控制器获取电池温度/);
  await assert.rejects(extractDisclosureMaterial({ fileName: "错误.doc", buffer: Buffer.from("这不是DOC二进制") }), /有效的 DOC/);
});
function record(type, payload, options = 0) {
  const header = Buffer.alloc(8); header.writeUInt16LE(options); header.writeUInt16LE(type, 2); header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}
function blip(image = png) { return record(0xf01e, Buffer.concat([Buffer.alloc(16), Buffer.from([255]), image]), 0x6e00); }
function bse(imageRecord, references = 1, delayed = false) {
  const header = Buffer.alloc(36); header[0] = 6; header[1] = 6;
  header.writeUInt32LE(imageRecord.length, 20); header.writeUInt32LE(references, 24); header.writeUInt32LE(delayed ? 2048 : 0xffffffff, 28);
  return record(0xf007, Buffer.concat([header, ...(delayed ? [] : [imageRecord])]), 0x62);
}
function streams({ text = body, drawing = Buffer.alloc(0), inline = Buffer.alloc(0) } = {}) {
  const word = Buffer.alloc(4096), table = Buffer.alloc(4096), data = Buffer.alloc(4096);
  word.writeUInt16LE(0xa5ec); word.writeUInt16LE(0xc1, 2); word.writeUInt16LE(0x200, 0xa);
  word.writeUInt32LE(1024, 0x18); word.writeUInt32LE(text.length, 0x4c); word.writeUInt32LE(21, 0x1a6);
  Buffer.from(text, "utf16le").copy(word, 1024);
  table[0] = 2; table.writeUInt32LE(16, 1); table.writeUInt32LE(text.length, 9); table.writeUInt32LE(1024, 15);
  if (drawing.length) { word.writeUInt32LE(128, 0x22a); word.writeUInt32LE(drawing.length, 0x22e); drawing.copy(table, 128); }
  if (inline.length) {
    word.writeUInt32LE(64, 0xfa); word.writeUInt32LE(12, 0xfe);
    table.writeUInt32LE(1024, 64); table.writeUInt32LE(1026, 68); table.writeUInt32LE(6, 72);
    const fkp = word.subarray(3072, 3584); fkp.writeUInt32LE(1024); fkp.writeUInt32LE(1026, 4); fkp[8] = 10; fkp[20] = 6;
    fkp.writeUInt16LE(0x6a03, 21); fkp.writeUInt32LE(0, 23); fkp[511] = 1;
    data.writeUInt32LE(68 + inline.length); data.writeUInt16LE(68, 4); data.writeUInt16LE(0x64, 6); inline.copy(data, 68);
  }
  return { word, table, data };
}
// 有真实 FAT、目录和 Word piece table 的内存 OLE 文档，不依赖 Word 或转换进程。
function ole({ word, table, data }) {
  const header = Buffer.alloc(512), directory = Buffer.alloc(512), fat = Buffer.alloc(512, 255);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(header); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28); header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); header.writeUInt32LE(0, 48); header.writeUInt32LE(4096, 56);
  header.writeInt32LE(-2, 60); header.writeInt32LE(-2, 68); header.fill(255, 76); header.writeUInt32LE(25, 76);
  function entry(index, name, type, sector, size, child = -1, right = -1) {
    const offset = index * 128; Buffer.from(name + "\0", "utf16le").copy(directory, offset);
    directory.writeUInt16LE((name.length + 1) * 2, offset + 64); directory[offset + 66] = type; directory[offset + 67] = 1;
    directory.writeInt32LE(-1, offset + 68); directory.writeInt32LE(right, offset + 72); directory.writeInt32LE(child, offset + 76);
    directory.writeInt32LE(sector, offset + 116); directory.writeUInt32LE(size, offset + 120);
  }
  entry(0, "Root Entry", 5, -2, 0, 1); entry(1, "WordDocument", 2, 1, 4096, -1, 2); entry(2, "1Table", 2, 9, 4096, -1, 3); entry(3, "Data", 2, 17, 4096);
  fat.writeInt32LE(-2, 0); fat.writeInt32LE(-3, 25 * 4);
  for (const first of [1, 9, 17]) for (let i = first; i < first + 8; i++) fat.writeInt32LE(i === first + 7 ? -2 : i + 1, i * 4);
  return Buffer.concat([header, directory, word, table, data, fat]);
}

test("历史DOC资源工具可读取正文和图像，不调用页面渲染器，不伪造页码", async () => {
  const drawing = record(0xf000, record(0xf001, bse(blip()), 15), 15);
  const buffer = ole(streams({ drawing }));
  assert.match(await extractLegacyDocText(buffer), /冷却支路/);
  assert.deepEqual((await extractLegacyDocAssets(buffer)).images[0].data, png);
  const originalRender = renderer.renderDisclosurePages;
  renderer.renderDisclosurePages = async () => { throw new Error("不应转换PDF"); };
  const parser = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  const originalRecognize = parser.recognizeDisclosurePage;
  parser.recognizeDisclosurePage = async image => {
    assert.equal(image.label, "DOC内嵌图像1");
    return { blocks: [{ kind: "figure", text: "图1：温度传感器→控制器→阀门。" }], unreadable: false };
  };
  try {
    const material = await extractDirectDoc({ buffer }, extractLegacyDocText);
    const parsed = { ...material, technicalSolution: material.text, parseWarnings: material.warnings };
    assert.match(parsed.technicalSolution, /冷却支路/);
    assert.equal(parsed.pageCount, undefined);
    assert.ok(parsed.sourceBlocks.every(block => block.page === undefined));
    assert.match(parsed.sourceBlocks.find(block => block.origin === "vision_observation").text, /非原文逐字转录/);
    assert.deepEqual(parsed.parseWarnings, []);
  } finally { renderer.renderDisclosurePages = originalRender; parser.recognizeDisclosurePage = originalRecognize; }
});

test("活动图片引用含行内及延迟资源，去重并排除未使用图片", async () => {
  const drawing = record(0xf000, record(0xf001, Buffer.concat([bse(blip(Buffer.from("unused-asset")), 0), bse(blip(), 1, true)]), 15), 15);
  const parts = streams({ drawing, inline: blip() }); blip().copy(parts.word, 2048);
  const result = readDocDrawingAssets(parts.word, parts.table, parts.data);
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.images[0].data, png);
  assert.deepEqual(result.warnings, []);
});

test("带删除标记的行内图片不导入，DOC默认直接读取并保留显式整页识别", async () => {
  const parts = streams({ inline: blip() });
  const fkp = parts.word.subarray(3072, 3584);
  fkp[20] = 9; fkp.writeUInt16LE(0x0800, 27); fkp[29] = 1;
  assert.equal(readDocDrawingAssets(parts.word, parts.table, parts.data).images.length, 0);
  const old = process.env.DISCLOSURE_DOC_PARSE_MODE;
  const originalRender = renderer.renderDisclosurePages;
  process.env.DISCLOSURE_DOC_PARSE_MODE = "direct";
  renderer.renderDisclosurePages = async () => { throw new Error("模拟整页转换故障"); };
  try {
    const parsed = await parseDisclosureFile({ fileName: "test.doc", buffer: ole(parts), multimodal: false });
    assert.equal(parsed.parseMode, "text");
    await assert.rejects(parseDisclosureFile({ fileName: "test.doc", buffer: ole(parts), multimodal: true }), /模拟整页转换故障/);
  }
  finally {
    renderer.renderDisclosurePages = originalRender;
    if (old === undefined) delete process.env.DISCLOSURE_DOC_PARSE_MODE; else process.env.DISCLOSURE_DOC_PARSE_MODE = old;
  }
});

test("纯正文DOC不调用图片模型，保留原文符号与表格分隔并提示布局限制", async () => {
  const buffer = ole(streams({ text: body + "部件\x07参数\r阀门\x07温度≤35℃、“原文引号”\r" }));
  let calls = 0;
  const result = await extractDirectDoc({ buffer }, extractLegacyDocText, { recognize: async () => { calls++; throw new Error("不应识别"); } });
  assert.equal(calls, 0);
  assert.match(result.text, /温度≤35℃、“原文引号”/);
  assert.ok(result.text.includes("\t"));
  assert.ok(result.warnings.some(warning => warning.includes("合并单元格")));
});

test("无法还原的绘制形状、矢量附图、损坏记录均明确提示，正文仍保留", async () => {
  const drawing = record(0xf000, Buffer.concat([record(0xf00a, Buffer.alloc(8), 1 << 4), record(0xf01b, Buffer.alloc(16))]), 15);
  const buffer = ole(streams({ drawing }));
  const result = await extractDirectDoc({ buffer }, extractLegacyDocText);
  assert.match(result.text, /控制器获取电池温度/);
  assert.ok(result.warnings.some(warning => warning.includes("EMF/WMF")));
  assert.ok(result.warnings.some(warning => warning.includes("原生绘制形状")));
  const corrupt = streams(); corrupt.word.writeUInt32LE(4000, 0x22a); corrupt.word.writeUInt32LE(500, 0x22e);
  assert.ok(readDocDrawingAssets(corrupt.word, corrupt.table, corrupt.data).warnings.some(warning => warning.includes("记录损坏")));
});

test("一张附图识别失败不阻断正文及其他图片，未完成事项明确标出", async () => {
  const result = await extractDirectDoc({ buffer: Buffer.from("mock") }, async () => body, {
    assets: async () => ({ images: [{ name: "附图一", data: png }, { name: "附图二", data: png }], warnings: [] }),
    recognize: async image => { if (image.label === "附图一") throw new Error("模型连接失败"); return { blocks: [{ kind: "figure", text: "可见的连接关系" }], unreadable: false }; },
  });
  assert.match(result.text, /控制器获取电池温度/);
  assert.match(result.text, /可见的连接关系/);
  assert.ok(result.warnings.some(warning => warning.includes("附图一识别失败")));
  assert.ok(!result.warnings.some(warning => warning.includes("附图二识别失败")));
});

test("资源检查失败及图片超过上限时明确提示，没有自动启动整页转换", async () => {
  const failed = await extractDirectDoc({ buffer: Buffer.alloc(0) }, async () => body, { assets: async () => { throw new Error("资源检查失败"); } });
  assert.match(failed.text, /冷却支路/);
  assert.ok(failed.warnings.some(warning => warning.includes("不能确认附图是否完整")));
  const previous = process.env.DISCLOSURE_DOC_MAX_IMAGES; process.env.DISCLOSURE_DOC_MAX_IMAGES = "1";
  try {
    let calls = 0;
    const limited = await extractDirectDoc({ buffer: Buffer.alloc(0) }, async () => body, {
      assets: async () => ({ images: [{ name: "图1", data: png }, { name: "图2", data: png }], warnings: [] }),
      recognize: async () => { calls++; return { unreadable: false, blocks: [{ kind: "figure", text: "图示" }] }; },
    });
    assert.equal(calls, 1); assert.ok(limited.warnings.some(warning => warning.includes("剩余 1 张未识别")));
  } finally { if (previous === undefined) delete process.env.DISCLOSURE_DOC_MAX_IMAGES; else process.env.DISCLOSURE_DOC_MAX_IMAGES = previous; }
});
