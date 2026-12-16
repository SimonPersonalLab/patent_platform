require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const { DOMParser } = require("@xmldom/xmldom");
const {initialState} = require("../../src/modules/disclosure/contracts.ts");
const {exportDisclosure} = require("../../src/modules/disclosure/server/export.ts");
const {exportLines, exportParagraph} = require("../../src/modules/disclosure/server/word-layout.ts");

test("Markdown标题与强调转为Word格式，公式乘号、下划线与参数保持原文", () => {
  const heading = exportParagraph("<w:p></w:p>", "**四、有益效果**");
  assert.ok(!heading.includes("**"));
  assert.match(heading, /<w:b\/>/);
  assert.match(heading, /w:eastAsia="黑体"/);
  assert.match(heading, /w:firstLine="0"/);
  const body = exportParagraph("<w:p></w:p>", "温度为**25℃**，Score=0.4*(1/Distance)，T_th=5℃，`SOC`低于80%。");
  assert.match(body, /Score=0.4\*\(1\/Distance\)，T_th=5℃/);
  assert.ok(!body.includes("**"));
  assert.ok(!body.includes("`"));
  assert.match(body, /w:eastAsia="宋体"/);
});

test("控制字符分段与列表首行两字符缩进，不输出方框控制字符", () => {
  assert.deepEqual(exportLines("第一段\u000b\u000b第二段\u0001\n \n第三段"), ["第一段", "第二段", "第三段"]);
  const list = exportParagraph("<w:p></w:p>", "- 效率提高8%～10%");
  assert.match(list, /• 效率提高8%～10%/);
  assert.match(list, /w:firstLineChars="200"/);
  assert.ok(!list.includes("w:hanging"));
});

test("连续四格空白及制表符转为分段，普通空格与技术符号保留", () => {
  assert.deepEqual(exportLines("四、有益效果\u3000\u3000\u3000\u30001. 效率提高。    2. 成本降低。\t3. 控制更稳。"),
    ["四、有益效果", "1. 效率提高。", "2. 成本降低。", "3. 控制更稳。"]);
  assert.deepEqual(exportLines("Vehicle A/B/C，Score = 0.4 * (1 / Distance)，1  2   3"),
    ["Vehicle A/B/C，Score = 0.4 * (1 / Distance)，1  2   3"]);
});

test("真实模板导出标题与列表分段，无Markdown标记或异常控制字符", async () => {
  const state = initialState();
  state.sections.beneficialEffects = "**四、有益效果**\n\n1. 效率提高8%～10%。\u000b2. 功率密度提高15%。";
  const zip = new AdmZip(await exportDisclosure(state, [], 1));
  const xml = zip.readAsText("word/document.xml");
  assert.ok(!xml.includes("**"));
  assert.ok(!xml.includes("\u000b"));
  assert.match(xml, /1\. 效率提高8%～10%。/);
  assert.match(xml, /2\. 功率密度提高15%。/);
  assert.match(xml, /四、有益效果/);
  assert.equal(state.sections.beneficialEffects.startsWith("**"), true);
});

test("交底书关键术语逐项加粗，释义另起缩进段落，保留长文本及未填释义的术语", async () => {
  const state = initialState();
  const term = 'T<&>__x__"校验"';
  const meaning = "当 T < 0.5 且 V > 0 时，保持原始采样结果。";
  const long = "测量值随环境温度变化。".repeat(200);
  state.keywords = [
    { term, definition: meaning + "\r\n" + long },
    { term: "NTC", definition: "  " },
    { term: "空\u0000气\ufffe流量", definition: "A & B\u000bC" },
    { term: "\u0001\uffff", definition: "忽略无术语释义" },
  ];
  const zip = new AdmZip(await exportDisclosure(state, [], 1));
  const xml = zip.readAsText("word/document.xml");
  assert.doesNotMatch(xml, /[\u0000\u0001\u000b\ufffe\uffff]|忽略无术语释义/);
  const errors = [];
  const document = new DOMParser({ errorHandler: (_, error) => errors.push(error) }).parseFromString(xml, "text/xml");
  assert.deepEqual(errors, []);
  const body = document.getElementsByTagName("w:body")[0];
  const text = node => Array.from(node.getElementsByTagName("w:t"), run => run.textContent).join("");
  const blocks = Array.from(body.childNodes).filter(node => node.nodeName === "w:p" && text(node));
  const paragraphs = blocks.slice(blocks.findIndex(node => text(node) === "关键术语释义"));
  assert.deepEqual(paragraphs.map(text), [
    "关键术语释义", term, meaning, long, "NTC", "空气流量", "A & B", "C",
  ]);
  const prop = (index, tag, attribute = "w:val") =>
    paragraphs[index].getElementsByTagName(tag)[0].getAttribute(attribute);
  assert.equal(prop(0, "w:keepNext"), "1");
  assert.equal(prop(1, "w:keepNext"), "1");
  assert.equal(prop(3, "w:keepLines"), "0");
  assert.equal(prop(4, "w:keepNext"), "0");
  for (const [index, paragraph] of paragraphs.entries()) {
    const bold = [0, 1, 4, 5].includes(index);
    assert.equal(paragraph.getElementsByTagName("w:b").length, bold ? 1 : 0);
    assert.equal(prop(index, "w:ind", "w:left"), bold ? "0" : "480");
  }
});
