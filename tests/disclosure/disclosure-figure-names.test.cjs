require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const {
  findFigureName,
  readFigureTitle,
  normalizeFigureName,
  figureCaption,
  missingFigureNames,
} = require("../../src/modules/disclosure/domain/figure-names.ts");
const {
  extractNamedDocxImages,
} = require("../../src/modules/disclosure/server/docx-figures.ts");
const {
  exportDisclosure,
} = require("../../src/modules/disclosure/server/export.ts");
const { initialState } = require("../../src/modules/disclosure/contracts.ts");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=",
  "base64",
);
const p = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const image = (id) =>
  `<w:p><w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r></w:p>`;
function docx(body) {
  const zip = new AdmZip();
  // 故意将压缩包媒体顺序反置，确保按正文引用而不是媒体文件列表匹配图名。
  zip.addFile("word/media/second.png", png);
  zip.addFile("word/media/first.png", png);
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`,
    ),
  );
  zip.addFile(
    "word/_rels/document.xml.rels",
    Buffer.from(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="one" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/first.png"/><Relationship Id="two" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/second.png"/></Relationships>',
    ),
  );
  return zip.toBuffer();
}
test("正文明确的图题支持数字、中文编号和原文说明形式，不把引用句当成名称", () => {
  assert.equal(
    findFigureName("如图2所示，执行以下步骤。\n图2 差分包生成流程图", 2),
    "差分包生成流程图",
  );
  assert.equal(
    findFigureName("图二为节点连接结构示意图。", 2),
    "节点连接结构示意图",
  );
  assert.equal(findFigureName("图２：控制流程图", 2), "控制流程图");
  assert.equal(findFigureName("图1一体化升级结构示意图",1),"一体化升级结构示意图");
  assert.equal(normalizeFigureName("图2二维连接结构图"),"二维连接结构图");
  assert.equal(findFigureName("图1所示流程按如下条件运行。", 1), "");
  assert.equal(readFigureTitle("图1、图2为系统结构图"), null);
  assert.equal(findFigureName("图1 结构图\n图1 另一个结构图", 1), "");
});
test("DOCX按正文图片顺序取相邻图题，保留中文及XML特殊字符", () => {
  const images = extractNamedDocxImages(
    docx(
      image("one") +
        p("图1 系统&lt;连接&gt;结构图") +
        image("two") +
        p("图2 差分包生成流程图"),
    ),
  );
  assert.deepEqual(
    images.map((item) => item.caption),
    ["系统<连接>结构图", "差分包生成流程图"],
  );
  assert.match(images[0].name, /附图1/);
  assert.equal(images.length, 2);
});
test("图题集中在附图说明时按完整编号映射，没有图名不能借用上一张的名称", () => {
  const named = extractNamedDocxImages(
    docx(
      image("one") +
        image("two") +
        p("附图说明") +
        p("图1 系统结构图") +
        p("图2 控制流程图"),
    ),
  );
  assert.deepEqual(
    named.map((item) => item.caption),
    ["系统结构图", "控制流程图"],
  );
  const missing = extractNamedDocxImages(
    docx(
      image("one") +
        p("图1 系统结构图") +
        image("two") +
        p("如图2所示执行控制。"),
    ),
  );
  assert.deepEqual(
    missing.map((item) => item.caption),
    ["系统结构图", ""],
  );
});
test("没有可靠图名时留空；图号和临时内部文件名不能代替名称", () => {
  const images = extractNamedDocxImages(
    docx(image("one") + p("图片描述暂未提供")),
  );
  assert.equal(images[0].caption, "");
  assert.equal(normalizeFigureName("图2"), "");
  assert.equal(normalizeFigureName("DOCX内嵌附图2.png"), "");
  assert.deepEqual(
    missingFigureNames([{ caption: "图1" }, { caption: "流程图" }]),
    [1],
  );
});
test("导出使用图序号加输入名称，去除重复图号，不暴露内部文件名", async () => {
  const state = initialState();
  state.sections.technicalSolution = "处理过程见图1。";
  state.images = [
    {
      id: crypto.randomUUID(),
      name: "DOCX内嵌附图2.png",
      caption: "图2 差分包生成流程图",
      detection: "passed",
      reason: "",
    },
  ];
  const zip = new AdmZip(
    await exportDisclosure(state, [{ data: png, mime: "image/png" }], 1),
  );
  const xml = zip.readAsText("word/document.xml");
  assert.match(xml, /图1 差分包生成流程图/);
  assert.doesNotMatch(xml, /图1 图2|DOCX内嵌附图2/);
  assert.equal(figureCaption(2, "图3 系统结构图"), "图3 系统结构图");
  state.images[0].caption = "";
  const unnamedZip = new AdmZip(
    await exportDisclosure(state, [{ data: png, mime: "image/png" }], 1),
  );
  const unnamedXml = unnamedZip.readAsText("word/document.xml");
  assert.match(unnamedXml, /<w:t[^>]*>图1<\/w:t>/);
  assert.doesNotMatch(unnamedXml, /DOCX内嵌附图2/);
});
test("原文图题与系统图题只导出一份，正文中的图号引用仍保留",async()=>{
 const state=initialState();
 state.sections.technicalSolution="如图1所示，设备执行监测。\n图 1:系统组成\n后续正文。";
 state.images=[{id:crypto.randomUUID(),name:"diagram.png",caption:"系统组成",detection:"passed",reason:"",textOffset:state.sections.technicalSolution.indexOf("后续正文")}];
 const zip=new AdmZip(await exportDisclosure(state,[{data:png,mime:"image/png"}],1));
 const xml=zip.readAsText("word/document.xml");
 assert.equal((xml.match(/系统组成/g)||[]).length,1);
 assert.match(xml,/如图1所示/);
 assert.ok(xml.indexOf("图1 系统组成")<xml.indexOf("后续正文"));
 assert.match(state.sections.technicalSolution,/图 1:系统组成/);
});
