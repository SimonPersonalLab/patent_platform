require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extractPdfDisclosureFigures } = require("../../src/modules/disclosure/server/pdf-disclosure-figures.ts");
const { imageTextOffset } = require("../../src/modules/disclosure/domain/inline-image-layout.ts");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jx6kAAAAASUVORK5CYII=", "base64");

test("专利 PDF 从正式附图页提取图片，并从附图说明获取原图名", async () => {
  const calls = [];
  const parser = { getImage: async ({ partial: [number] }) => {
    calls.push(number);
    return { pages: [{ images: number === 3 ? [{ data: png }, { data: png }] : [] }] };
  } };
  const pages = [
    { num: 1, text: "(57) 摘要" },
    { num: 2, text: "附图说明\n[0010] 图1为模具结构图；\n[0011] 图2为顶出机构图。" },
    { num: 3, text: "图1\n图2\nCN123456789U 说明书附图 1/2 页" },
    { num: 4, text: "图3\nCN123456789U 说明书附图 2/2 页" },
  ];
  const result = await extractPdfDisclosureFigures(parser, pages, pages[1].text, 10);
  assert.deepEqual(calls, [3, 4]);
  assert.deepEqual(result.images.map(image => [image.sourceFigureNumber, image.caption]), [
    [1, "模具结构图"], [2, "顶出机构图"],
  ]);
  assert.match(result.warnings[0], /第 4 页未提取到独立附图/);
});

test("图号和图片数量不一致时保留可提取图片，图名待用户核对", async () => {
  const parser = { getImage: async () => ({ pages: [{ images: [{ data: png }] }] }) };
  const text = "图1为模具结构图。\n图2为顶出机构图。";
  const result = await extractPdfDisclosureFigures(parser, [{ num: 3, text: "图1\n图2\n说明书附图" }], text, 10);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].caption, "");
  assert.equal(result.images[0].sourceFigureNumber, undefined);
  assert.match(result.warnings[0], /图号与可提取图片无法一一对应/);
});

test("PDF 导入可保留图 11 以后图片，续传按已有图片数量核对图号", async () => {
  const labels = Array.from({ length: 12 }, (_, index) => index + 11);
  const parser = { getImage: async () => ({ pages: [{ images: labels.map(() => ({ data: png })) }] }) };
  const pages = [{ num: 1, text: "说明书附图\n" + labels.map(number => `图${number}`).join("\n") }];
  const text = labels.map(number => `图${number}为结构示意${number}。`).join("\n");
  const result = await extractPdfDisclosureFigures(parser, pages, text, 40, 10);
  assert.deepEqual(result.images.map(image => image.sourceFigureNumber), labels);
  assert.equal(result.images.at(-1).caption, "结构示意22");
  assert.deepEqual(result.warnings, []);
  const partial = await extractPdfDisclosureFigures(parser, pages, text, 2, 48);
  assert.equal(partial.images.length, 2);
  assert.match(partial.warnings.join("\n"), /超出剩余名额/);
  assert.match(partial.warnings.join("\n"), /原图号与当前交底书图号不同/);
});

test("PDF 图号和图名只用于标注，未手动定位的附图放在末尾", () => {
  const text = "请参阅图1～图5。\n如图2所示，顶针连接固定板。\n图2 顶出机构图\n完成后复位。";
  const image = { name: "PDF附图-第3页-1.png", caption: "顶出机构图", sourceFigureNumber: 2 };
  assert.equal(imageTextOffset(image, 1, text), text.length);
  assert.equal(imageTextOffset({ ...image, sourceFigureNumber: undefined }, 1, text), text.length);
  assert.equal(imageTextOffset({ ...image, textOffset: 5 }, 0, text), 5);
});
