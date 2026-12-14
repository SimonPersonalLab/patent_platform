require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const AdmZip = require("adm-zip");
const { PDFDocument } = require("pdf-lib");

const compile = (source) =>
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
require.extensions[".ts"] = (module, filename) =>
  module._compile(compile(fs.readFileSync(filename, "utf8")), filename);
const model = require("../../src/modules/patents/server/export/model.ts");
const { renderPatentDocx } = require("../../src/modules/patents/server/export/docx.ts");
const { renderPatentPdf } = require("../../src/modules/patents/server/export/pdf.ts");
const data = () => ({
  id: "ab7f2524-84c1-4991-b9c9-b57cc2b4df7a",
  number: "CN123456789A",
  kind: "A",
  title: "一种电池冷却结构",
  applicationNumber: "202600000001.0",
  applicationDate: "2025-01-17",
  publicationDate: "2026-10-22",
  applicants: [{ name: "测试单位", address: "测试地址" }],
  inventors: ["张某"],
  ipcCodes: ["H01M10/613"],
  abstract: "压力P<subgt;1</subgt;<130kPa，SO<sub>4</sub><sup>2−</sup>。",
  claims: [
    "1.一种冷却结构，包括流道。",
    "2.根据权利要求1所述的结构，包括阀门。",
  ],
  description: [
    { text: "技术领域", heading: true },
    { text: "本发明涉及动力电池热管理。" },
  ],
  images: [{ label: "图1", section: "drawings", missing: true }],
  warnings: ["图1暂时无法读取"],
});

test("JSONB 字符串及转义换行恢复为完整的多条权利要求", () => {
  const raw = JSON.stringify(
    "1.一种结构，包括流道。\\n2.根据权利要求1所述的结构。\n3.末项权利要求。",
  );
  assert.deepEqual(model.splitExportClaims(raw), [
    "1.一种结构，包括流道。",
    "2.根据权利要求1所述的结构。",
    "3.末项权利要求。",
  ]);
  assert.deepEqual(
    model.splitExportClaims(
      JSON.stringify([{ number: 5, text: "一种结构" }, { text: "6.末项" }]),
    ),
    ["5.一种结构", "6.末项"],
  );
});

test("说明书保持原章节和内容，附图说明只出现一次，新增未知章节不丢失", () => {
  const parts = model.descriptionParagraphs(
    JSON.stringify({
      embodiment: "具体实施方式\n最终实施内容",
      disclosure: "实用新型内容\n内容正文",
      technical_field: "技术领域\n领域正文",
      drawings_description: "附图说明\n图1为结构示意图。",
      extra: "新增原文",
    }),
    "图1为结构示意图。",
  );
  assert.equal(parts[0].text, "技术领域");
  assert.ok(parts.some((item) => item.text === "发明内容" && item.heading));
  assert.ok(!parts.some((item) => item.text === "实用新型内容" && item.heading));
  assert.equal(parts.filter((item) => item.text === "附图说明").length, 1);
  for (const text of ["最终实施内容", "内容正文", "领域正文", "新增原文"])
    assert.ok(parts.some((item) => item.text === text));
});

test("普通说明书中的实用新型章节标题统一为发明内容，正文保持原文", () => {
  const parts = model.descriptionParagraphs("技术领域\n领域正文\n实用新型内容\n本实用新型提供一种结构。");
  assert.ok(parts.some(item => item.text === "发明内容" && item.heading));
  assert.ok(parts.some(item => item.text === "本实用新型提供一种结构。"));
});

test("原有段落编号连续保留，著录号不重复拼接国家与文献种类", () => {
  assert.deepEqual(
    model
      .numberedDescription([
        { text: "技术领域", heading: true },
        { text: "[0010]原文" },
        { text: "下一段" },
      ])
      .map((item) => item.text),
    ["技术领域", "[0010]原文", "[0011]　下一段"],
  );
  assert.equal(model.documentNumber("CN", "CN123456789A", "A"), "CN123456789A");
  assert.equal(model.documentNumber("CN", "123456789", "B"), "CN123456789B");
});

test("Word 包含全部原文、可编辑上下标、分节、缺失图片说明，输入不能注入 XML", () => {
  const fixture = data();
  fixture.claims.push('3.含有 & <xml> "特殊字符" 的原文。');
  const zip = new AdmZip(renderPatentDocx(fixture));
  const xml = zip.readAsText("word/document.xml");
  assert.ok(xml.includes("根据权利要求1所述的结构"));
  assert.ok(xml.includes("原始图像暂时无法读取"));
  assert.match(xml, /w:vertAlign w:val="subscript"/);
  assert.match(xml, /w:vertAlign w:val="superscript"/);
  assert.ok(xml.includes("&amp; &lt;xml&gt; &quot;特殊字符&quot;"));
  assert.ok(!xml.includes("<subgt;") && !xml.includes("<xml>"));
  assert.equal((xml.match(/<w:sectPr>/g) || []).length, 4);
  assert.match(xml, /w:pgSz w:w="11906" w:h="16838"/);
  assert.ok(zip.getEntry("word/_rels/document.xml.rels"));
  assert.ok(!zip.getEntries().some((entry) => entry.entryName.includes("vba")));
});

test("PDF 长说明书自动分页，所有页保持 A4，保留文档标识与可提取的嵌入字体", async () => {
  const fixture = data();
  fixture.description.push(
    ...Array.from({ length: 50 }, (_, i) => ({
      text:
        `第${i + 1}段：` + "冷却介质经独立流道分配至不同电池模组。".repeat(5),
    })),
  );
  const bytes = await renderPatentPdf(fixture);
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 6);
  assert.equal(pdf.getTitle(), fixture.title);
  assert.equal(pdf.getSubject(), fixture.number);
  for (const page of pdf.getPages()) {
    assert.ok(Math.abs(page.getWidth() - 595.276) < 0.01);
    assert.ok(Math.abs(page.getHeight() - 841.89) < 0.01);
  }
});

function route(loader) {
  const exports = {};
  const imports = {
    "@/modules/patents/server/export/load": { loadPatentExport: loader },
    "@/modules/patents/server/export/model": model,
    "@/modules/patents/server/export/pdf": {
      renderPatentPdf: async () => Buffer.from("%PDF-test"),
    },
    "@/modules/patents/server/export/docx": { renderPatentDocx },
  };
  const source = fs.readFileSync(
    path.join(__dirname, "../../app/api/patents/[id]/export/route.ts"),
    "utf8",
  );
  vm.runInNewContext(compile(source), {
    exports,
    require: (name) => imports[name],
    Response,
    URL,
    Uint8Array,
    console: { error() {} },
  });
  return (id, format = "pdf") =>
    exports.GET(
      new Request(`http://localhost/api/patents/${id}/export?format=${format}`),
      { params: Promise.resolve({ id }) },
    );
}

test("非法参数在读库前拒绝，不存在的专利返回 404", async () => {
  let reads = 0;
  const get = route(async () => {
    reads++;
    return null;
  });
  assert.equal((await get("bad-id")).status, 400);
  assert.equal((await get(data().id, "html")).status, 400);
  assert.equal(reads, 0);
  assert.equal((await get(data().id)).status, 404);
});

test("两种下载格式正确设置附件和中文文件名，缺图警告传给界面", async () => {
  const get = route(async () => data());
  for (const format of ["pdf", "docx"]) {
    const response = await get(data().id, format);
    assert.equal(response.status, 200);
    assert.ok(
      response.headers
        .get("Content-Disposition")
        .startsWith("attachment; filename*=UTF-8''"),
    );
    assert.ok(
      decodeURIComponent(response.headers.get("Content-Disposition")).includes(
        `${data().title}.${format}`,
      ),
    );
    assert.equal(response.headers.get("X-Patent-Export-Warnings"), "1");
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.headers.get("Content-Length"), String(bytes.length));
    assert.ok(
      bytes.subarray(0, format === "pdf" ? 4 : 2).toString() ===
        (format === "pdf" ? "%PDF" : "PK"),
    );
  }
});

test("导出异常返回可读错误，不下载错误文件或泄露数据库错误", async () => {
  const response = await route(async () => {
    throw new Error("secret database credentials");
  })(data().id);
  assert.equal(response.status, 500);
  assert.ok(!(await response.text()).includes("secret"));
  assert.equal(response.headers.get("Content-Disposition"), null);
});
