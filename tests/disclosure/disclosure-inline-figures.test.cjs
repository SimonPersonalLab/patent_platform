require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const { initialState } = require("../../src/modules/disclosure/contracts.ts");
const {
  exportDisclosure,
} = require("../../src/modules/disclosure/server/export.ts");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=",
  "base64",
);
async function render(text, count = 1, extra = {}) {
  const state = initialState();
  Object.assign(state.sections, {
    technicalSolution: text,
    beneficialEffects: "效果正文标记",
    protectionPoints: "保护点正文标记",
    ...extra,
  });
  state.images = Array.from({ length: count }, (_, index) => ({
    id: crypto.randomUUID(),
    name: `sample-${index + 1}.png`,
    caption: `结构示意${index + 1}`,
    detection: "pending",
    reason: "",
  }));
  const zip = new AdmZip(
    await exportDisclosure(
      state,
      state.images.map(() => ({ data: png, mime: "image/png" })),
      1,
    ),
  );
  return { xml: zip.readAsText("word/document.xml"), zip };
}
function cellFor(xml, text) {
  const cell = (xml.match(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g) || []).find(
    (cell) => cell.includes(text),
  );
  assert.ok(cell, `未找到正文单元格：${text}`);
  return cell;
}
const drawing = (number) => `r:embed="rIdDisclosure${number}"`;
test("背景图片留在背景单元格，技术图片留在方案单元格", async () => {
  const state = initialState();
  state.sections.techBackground = "现有技术背景图示。";
  state.sections.technicalSolution = "本发明方案正文。";
  state.images = [
    {id:crypto.randomUUID(),name:"background.png",caption:"现有结构图",section:"techBackground",detection:"pending",reason:""},
    {id:crypto.randomUUID(),name:"solution.png",caption:"方案结构图",detection:"pending",reason:""},
  ];
  const zip = new AdmZip(await exportDisclosure(state,[{data:png,mime:"image/png"},{data:png,mime:"image/png"}],1));
  const xml = zip.readAsText("word/document.xml");
  assert.ok(cellFor(xml,"现有技术背景图示。").includes(drawing(1)));
  assert.ok(!cellFor(xml,"本发明方案正文。").includes(drawing(1)));
  assert.ok(cellFor(xml,"本发明方案正文。").includes(drawing(2)));
});
test("只有唯一匹配的独立图题可在技术方案单元格内自动定位附图", async () => {
  const { xml } = await render(
    "方案开头\n传感器连接关系如图1所示。\n图1：结构示意1\n继续说明控制步骤。\n再次参见图1。",
  );
  const cell = cellFor(xml, "方案开头");
  assert.ok(
    cell.indexOf("传感器连接关系如图1所示。") < cell.indexOf(drawing(1)),
  );
  assert.ok(cell.indexOf(drawing(1)) < cell.indexOf("继续说明控制步骤。"));
  assert.equal((xml.match(/r:embed="rIdDisclosure1"/g) || []).length, 1);
  assert.ok(xml.indexOf(drawing(1)) < xml.indexOf("效果正文标记"));
  assert.ok(!xml.includes("DISCLOSURE_BODY_"));
  assert.match(cell, /<w:keepNext w:val="1"\/>/);
});
test("没有引用的图片留在技术方案正文末尾，不追加到整个表格之后", async () => {
  const { xml } = await render("无图号方案正文<&>\n最后一步", 2);
  const cell = cellFor(xml, "无图号方案正文&lt;&amp;&gt;");
  assert.ok(cell.indexOf("最后一步") < cell.indexOf(drawing(1)));
  assert.ok(cell.indexOf(drawing(1)) < cell.indexOf(drawing(2)));
  assert.ok(xml.indexOf(drawing(2)) < xml.indexOf("效果正文标记"));
});
test("超过十张附图也按材料顺序全部导出到方案末尾", async () => {
  const { xml } = await render("先参见图12。\n再参见图1。\n结束", 12);
  const cell = cellFor(xml, "先参见图12。");
  let position = cell.indexOf("结束");
  for (let number = 1; number <= 12; number++) {
    const next = cell.indexOf(drawing(number));
    assert.ok(next > position);
    position = next;
  }
});
test("其他章节及多图引用保留原文，附图仍留在技术方案末尾", async () => {
  const { xml } = await render("方案参见图二和图3。\n后续步骤", 3, {
    techBackground: "已有结构见图一。\n背景后续",
  });
  const background = cellFor(xml, "已有结构见图一。");
  assert.ok(!background.includes(drawing(1)));
  const solution = cellFor(xml, "方案参见图二和图3。");
  assert.ok(solution.indexOf("后续步骤") < solution.indexOf(drawing(1)));
  assert.ok(solution.indexOf(drawing(1)) < solution.indexOf(drawing(2)));
  assert.ok(solution.indexOf(drawing(2)) < solution.indexOf(drawing(3)));
});
test("正文里的同名短语不触发插图，导出保留特殊字符并忽略多余空行", async () => {
  const { xml } = await render(
    "结构示意1见下方，原文包含$&和<节点>。\n\n后续文字",
  );
  const cell = cellFor(xml, "原文包含$&amp;和&lt;节点&gt;");
  assert.ok(cell.indexOf("后续文字") < cell.indexOf(drawing(1)));
  assert.ok(!cell.includes('<w:t xml:space="preserve"></w:t>'));
  assert.match(cell, /w:before="0" w:after="0" w:line="300"/);
  assert.ok(!cell.includes('w:beforeLines="50"'));
});
test("正文暂为空时附图仍位于技术方案单元格，图题不丢失", async () => {
  const { xml } = await render("");
  const cell = cellFor(xml, drawing(1));
  assert.match(cell, /图1 结构示意1/);
  assert.ok(xml.indexOf(drawing(1)) < xml.indexOf("效果正文标记"));
});

test("无附图正文同样清理空行、使用独立段落且不插入软换行", async () => {
  const { xml } = await render("第一段\r\n\r\n  \r\n第二段", 0);
  const cell = cellFor(xml, "第一段");
  const paragraphs = cell.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g);
  assert.equal(paragraphs.filter(p => p.includes("第一段") || p.includes("第二段")).length, 2);
  assert.ok(!cell.includes("<w:br/>"));
  assert.ok(!cell.includes('<w:t xml:space="preserve"></w:t>'));
  assert.ok(!cell.includes("<w:cantSplit"));
});

test("高图等比限制高度，图片与图题成组但不串联下一段正文", async () => {
  const state = initialState();
  state.sections.technicalSolution = "图1所示。\n后续正文";
  state.images = [{ id: crypto.randomUUID(), name: "tall.png", caption: "控制流程图", detection: "pending", reason: "" }];
  const tall = Buffer.from(png);
  tall.writeUInt32BE(1000, 16);
  tall.writeUInt32BE(3000, 20);
  const zip = new AdmZip(await exportDisclosure(state, [{data:tall,mime:"image/png"}], 1));
  const xml = zip.readAsText("word/document.xml");
  const cell = cellFor(xml, "后续正文");
  assert.match(cell, /<wp:extent cx="1666667" cy="5000000"\/>/);
  const paragraphs = cell.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g);
  assert.match(paragraphs.find(p => p.includes("<w:drawing>")), /<w:keepNext w:val="1"\/>/);
  assert.match(paragraphs.find(p => p.includes("图1 控制流程图")), /<w:keepNext w:val="0"\/>/);
  assert.match(paragraphs.find(p => p.includes("后续正文")), /<w:keepNext w:val="0"\/>/);
});
