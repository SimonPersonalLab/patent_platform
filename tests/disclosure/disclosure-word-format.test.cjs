require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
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
