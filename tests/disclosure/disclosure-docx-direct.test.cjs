require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const AdmZip = require("adm-zip");
const {
  readDocxStructure,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/docx-structure.ts");
const {
  extractDirectDocx,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/docx-direct-parser.ts");
const {
  parseDisclosureFile,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const {
  extractDisclosureMaterial,
  extractDisclosureWritingMaterial,
} = require("../../src/modules/disclosure/server/material-parser.ts");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const ns =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const p = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text, properties = "") =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${p(text)}</w:tc>`;
const drawing = (extra = "", mode = "inline") =>
  `<w:drawing><wp:${mode}><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="img"/>${extra}</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:${mode}></w:drawing>`;
function file(body, parts = {}) {
  const zip = new AdmZip();
  zip.addFile(
    "word/document.xml",
    Buffer.from(`<w:document ${ns}><w:body>${body}</w:body></w:document>`),
  );
  for (const [name, value] of Object.entries(parts))
    zip.addFile(name, Buffer.isBuffer(value) ? value : Buffer.from(value));
  return zip.toBuffer();
}
const imageParts = {
  "word/_rels/document.xml.rels":
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="img" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>',
  "word/media/image1.png": png,
};
const body = [
  "发明名称：电池温控装置",
  "技术领域：电池热管理技术。",
  "背景技术：现有电池冷却支路不能按温差独立调节流量。",
  "技术问题：改善不同区域电池的温度差异。",
  "技术方案：设置温度传感器、控制器及多个冷却支路，控制器接收各温度传感器的温度数据，依据温差调节对应支路阀门开度。",
  "技术保护点：依据区域温差分别调节各支路的阀门。",
  "有益效果：改善电池温度分布。",
]
  .map(p)
  .join("");

test("原生表格读取顺序、横纵合并和空单元格不丢失，不重复输出表格正文", () => {
  const buffer = file(
    p("表格之前") +
      `<w:tbl><w:tr>${cell("参数组", '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>')}${cell("温度阈值")}</w:tr><w:tr>${cell("", '<w:gridSpan w:val="2"/><w:vMerge/>')}${cell("≤35℃")}</w:tr></w:tbl>` +
      p("表格之后"),
  );
  const result = readDocxStructure(buffer);
  assert.deepEqual(
    result.sourceBlocks.map((b) => b.text),
    ["表格之前", "参数组", "温度阈值", "≤35℃", "表格之后"],
  );
  assert.equal(result.tableCount, 1);
  assert.equal(result.cells.length, 4);
  assert.equal(result.sourceBlocks[1].tableContext.columnSpan, 2);
  assert.equal(result.sourceBlocks[1].tableContext.rowSpan, 2);
  assert.equal(result.sourceBlocks[3].tableContext.column, 3);
  assert.ok(result.sourceBlocks.every((b) => b.page === undefined));
});

test("真实 DOCX 写作入口保留原生表格的来源、行列和样式，正文、预览及 Word 导出不重复", async () => {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { DisclosureSectionTables } = require("../../src/modules/disclosure/components/disclosure-section-tables.tsx");
  const { initialState, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
  const { extractDisclosureSections } = require("../../src/modules/disclosure/domain/material-sections.ts");
  const { applyExtractedUserChapters } = require("../../src/modules/disclosure/domain/chapter-policy.ts");
  const { tablesForSection } = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
  const { exportDisclosure } = require("../../src/modules/disclosure/server/export.ts");
  const columns = [2600, 1700, 1700, 2300];
  const header = ["指标", "现有技术", "本发明", "对应解决的缺陷"];
  const rows = [
    ["100 次循环容量保持率", "82%", "94%", "缺陷 2"],
    ["压制压力", "300 MPa", "120 MPa", "缺陷 3"],
    ["电解质颗粒破碎率", "28%", "6%", "缺陷 3"],
    ["临界电流密度（CCD）", "0.5 mA/cm²", "1.2 mA/cm²", "缺陷 4"],
    ["能量密度", "320 Wh/kg", "420 Wh/kg", "综合"],
  ];
  const styledValue = '<w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>45 Ω·cm</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r></w:p></w:tc>';
  const border = '<w:insideH w:val="dashed" w:sz="8" w:color="A1B2C3"/>';
  const table = '<w:tbl><w:tblPr><w:tblBorders>' + border + '</w:tblBorders></w:tblPr><w:tblGrid>' +
    columns.map(width => `<w:gridCol w:w="${width}"/>`).join("") + '</w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="420"/><w:tblHeader/></w:trPr>' + header.map(text => cell(text, '<w:shd w:fill="DDEEFF"/>')).join("") + '</w:tr>' +
    `<w:tr>${cell("界面阻抗（100 Hz）")}${cell("180 Ω·cm²")}${styledValue}${cell("缺陷 1")}</w:tr>` +
    rows.map(row => `<w:tr>${row.map(text => cell(text)).join("")}</w:tr>`).join("") +
    `<w:tr>${cell("共同条件", '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>')}${cell("室温")}${cell("记录值")}</w:tr>` +
    `<w:tr>${cell("", '<w:gridSpan w:val="2"/><w:vMerge/>')}${cell("100 Hz")}${cell("")}</w:tr></w:tbl>`;
  const input = {
    fileName: "对照材料.docx",
    buffer: file(p("五、有益效果（示例数据，需替换为实测）") + table +
      p("六、技术关键点和欲保护点") + p("压制过程中控制界面压力。")),
  };
  const material = await extractDisclosureWritingMaterial(input);
  assert.equal(material.tables.length, 1);
  assert.match(material.text, /五、有益效果[\s\S]*交底书附表-[\s\S]*六、技术关键点/);
  assert.doesNotMatch(material.text, /180 Ω·cm²/);
  const rawCell = material.sourceBlocks.find(block => block.text === "180 Ω·cm²");
  assert.equal(rawCell.origin, "native_text");
  assert.equal(rawCell.tableContext.column, 2);
  assert.equal(rawCell.tableContext.row, 2);
  const raw = await extractDisclosureMaterial(input);
  assert.equal(raw, material.sourceBlocks.map(block => block.text).join("\n\n"));
  assert.doesNotMatch(raw, /交底书附表-/);
  const state = initialState();
  state.sources = [{ id: "original", label: "对照材料.docx", ...material }];
  const restored = stateSchema.parse(JSON.parse(JSON.stringify(
    applyExtractedUserChapters(state, extractDisclosureSections(state)),
  )));
  assert.equal(restored.sections.techBackground, "");
  assert.equal(restored.sections.protectionPoints, "压制过程中控制界面压力。");
  assert.match(restored.sections.beneficialEffects, /^原表按/);
  assert.doesNotMatch(restored.sections.beneficialEffects, /180|附表-/);
  const [imported] = tablesForSection(restored, "beneficialEffects");
  assert.equal(imported.rows.length, 9);
  assert.deepEqual(imported.columns, columns);
  assert.equal(imported.qualification, "示例数据，需替换为实测");
  const html = renderToStaticMarkup(createElement(DisclosureSectionTables, { state: restored, section: "beneficialEffects" }));
  assert.match(html, /<table[\s\S]+<caption[^>]*>示例数据，需替换为实测<\/caption>/);
  assert.match(html, /background-color:#DDEEFF/);
  assert.match(html, /colSpan="2" rowSpan="2"/);
  assert.match(html, /<sup>2<\/sup>/);
  const zip = new AdmZip(await exportDisclosure(restored, [], 1));
  const xml = zip.readAsText("word/document.xml");
  assert.ok(xml.includes(border));
  assert.match(xml, /<w:gridSpan w:val="2"\/><w:vMerge w:val="restart"\/>/);
  assert.match(xml, /<w:gridSpan w:val="2"\/><w:vMerge\/>/);
  assert.match(xml, /<w:vertAlign w:val="superscript"\/>/);
  assert.equal(xml.match(/180 Ω·cm²/g)?.length, 1);
  assert.ok(xml.includes("示例数据，需替换为实测"));
  assert.doesNotMatch(xml, /交底书附表-|DISCLOSURE_BODY_/);
  const roundTrip = readDocxStructure(zip.toBuffer(), true);
  const originalMetric = roundTrip.sourceBlocks.find(block => block.text === "180 Ω·cm²");
  assert.equal(originalMetric.tableContext.column, 2);
  assert.equal(originalMetric.tableContext.row, 2);
});

test("写作入口同时保留原生表格、前后正文和行内图示的描述及来源", async (t) => {
  const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  t.mock.method(visual, "recognizeDisclosurePage", async () => ({
    blocks: [{ kind: "figure", text: "探头连接至控制模块" }],
    unreadable: false,
  }));
  const table = `<w:tbl><w:tr>${cell("参数")}${cell("范围")}</w:tr><w:tr>${cell("温度")}${cell("10℃至25℃")}</w:tr></w:tbl>`;
  const material = await extractDisclosureWritingMaterial({
    fileName: "原生表格及图片.docx",
    buffer: file(p("技术方案") + table + p("表后说明。") + `<w:p>${drawing()}</w:p>`, imageParts),
  });
  assert.equal(material.tables.length, 1);
  assert.match(material.text, /技术方案[\s\S]*交底书附表-[\s\S]*表后说明。[\s\S]*非原文逐字转录[\s\S]*探头连接至控制模块/);
  assert.equal(material.sourceBlocks.at(-1).origin, "vision_observation");
  assert.match(material.sourceBlocks.at(-1).locator, /引用位置/);
  assert.ok(material.sourceBlocks.find(block => block.text === "10℃至25℃").tableContext);
});

test("整页补充成功、部分成功或失败都保留原生表格，匹配的表格转录不重复导入", async (t) => {
  const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  const table = `<w:tbl><w:tr>${cell("参数")}${cell("范围")}</w:tr><w:tr>${cell("温度")}${cell("10℃至25℃")}</w:tr></w:tbl>`;
  const input = {
    fileName: "含浮动图形.docx",
    buffer: file(p("技术方案") + table + p("表后说明。") + `<w:p>${drawing("", "anchor")}</w:p>`, imageParts),
  };
  let transcribedRow = "|温度|10℃至25℃|";
  const pages = t.mock.method(visual, "extractMultimodalDisclosure", async () => {
    const sourceBlocks = [
      { id: "native", page: 1, origin: "native_text", locator: "第1页", text: "技术方案\n参数 范围\n温度 10℃至25℃\n表后说明。\n浮动框补充内容" },
      { id: "table", page: 1, origin: "vision_transcription", locator: "第1页表格转录", text: "|参数|范围|\n|---|---|\n" + transcribedRow },
      { id: "image", page: 1, origin: "vision_observation", locator: "第1页附图识别", text: "【附图描述】控制器与阀门连接" },
    ];
    return {
      text: sourceBlocks.map(block => block.text).join("\n\n"),
      sourceBlocks, warnings: pages.mock.callCount() ? ["第2页读取失败"] : [], totalPages: 2,
    };
  });
  for (const count of [0, 1]) {
    const material = await extractDisclosureWritingMaterial(input);
    assert.equal(material.warnings.length, count);
    assert.equal(material.tables.length, 1);
    assert.doesNotMatch(material.text, /10℃至25℃/);
    assert.match(material.text, /技术方案[\s\S]*交底书附表-[\s\S]*表后说明。[\s\S]*浮动框补充内容[\s\S]*控制器与阀门连接/);
    assert.equal(material.sourceBlocks.at(-1).locator, "第1页附图识别");
    assert.ok(material.sourceBlocks.some(block => block.locator === "第1页表格转录"));
  }
  transcribedRow = "|温度1|0℃至25℃|";
  const different = await extractDisclosureWritingMaterial(input);
  assert.equal(different.tables.length, 2, "内容拼接后相同但列不同的表格必须保留");
  pages.mock.mockImplementation(async () => { throw new Error("模拟转换失败"); });
  const partial = await extractDisclosureWritingMaterial(input);
  assert.equal(partial.tables.length, 1);
  assert.match(partial.text, /交底书附表-[\s\S]*表后说明/);
  assert.match(partial.warnings.join(""), /未完成补充识别/);
});

test("仅在可确定完整行列的情况下转换制表符分隔的数据表", () => {
  const { replaceDelimitedMaterialTables } = require("../../src/modules/disclosure/domain/material-tables.ts");
  const { createMaterialTableCollector } = require("../../src/modules/disclosure/server/material-table-collector.ts");
  const collector = createMaterialTableCollector();
  const text = "有益效果\n指标\t现有技术\t本发明\n阻抗\t180 Ω·cm²\t45 Ω·cm²";
  const reference = replaceDelimitedMaterialTables(text, collector.render);
  assert.match(reference, /交底书附表-/);
  assert.doesNotMatch(reference, /180|45 Ω/);
  assert.equal(collector.tables[0].rows[1].cells[1].paragraphs[0].runs[0].text, "180 Ω·cm²");
  const incomplete = text + "\n压力\t300 MPa";
  assert.equal(replaceDelimitedMaterialTables(incomplete, collector.render), incomplete);
  assert.equal(collector.tables.length, 1);
});

test("PDF 表格识别必须与文字层唯一吻合后才替换", () => {
  const { replaceEmbeddedMaterialTable } = require("../../src/modules/disclosure/domain/material-tables.ts");
  const { createMaterialTableCollector } = require("../../src/modules/disclosure/server/material-table-collector.ts");
  const collector = createMaterialTableCollector();
  const table = [["指标", "现有技术", "本发明"], ["阻抗（100 Hz）", "180 Ω·cm²", "45 Ω·cm²"]];
  const raw = "有益效果（示例数据，需替换为实测）\n指标\n现有技术\n本发明\n阻抗（100 Hz）\n180 Ω·cm²\n45 Ω·cm²\n保护点";
  const reference = replaceEmbeddedMaterialTable(raw, table, collector.render);
  assert.match(reference, /交底书附表-[\s\S]*保护点$/);
  assert.doesNotMatch(reference, /180|45 Ω/);
  assert.equal(collector.tables[0].qualification, "示例数据，需替换为实测");
  assert.equal(collector.tables[0].rows[1].cells[2].paragraphs[0].runs[0].text, "45 Ω·cm²");
  const mismatch = raw.replace("45 Ω", "65 Ω");
  assert.equal(replaceEmbeddedMaterialTable(mismatch, table, collector.render), mismatch);
  assert.equal(replaceEmbeddedMaterialTable(raw + "\n" + raw, table, collector.render), raw + "\n" + raw);
  assert.equal(collector.tables.length, 1);
});

test("单元格内段落、换行、制表符、Unicode符号和嵌套表格保持原序", () => {
  const buffer = file(
    `<w:tbl><w:tr><w:tc>${p("控制条件")}<w:p><w:r><w:t>温差≤5℃</w:t><w:br/><w:t>流量≥2L/min</w:t><w:tab/><w:t>调节阀</w:t></w:r></w:p><w:tbl><w:tr>${cell("嵌套参数")}</w:tr></w:tbl>${p("末尾")}</w:tc></w:tr></w:tbl>`,
  );
  const result = readDocxStructure(buffer);
  assert.deepEqual(
    result.sourceBlocks.map((b) => b.text),
    ["控制条件", "温差≤5℃\n流量≥2L/min\t调节阀", "嵌套参数", "末尾"],
  );
  assert.equal(result.sourceBlocks[2].tableContext.parentTableId, "DOCX表格1");
});

test("保留自动编号、接受的修订和复选框，排除已删除内容及域指令", () => {
  const numbering = `<w:numbering ${ns}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const item = (text) =>
    `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:del><w:r><w:delText>已删除</w:delText></w:r></w:del><w:ins><w:r><w:t>${text}</w:t></w:r></w:ins><w:r><w:instrText>不应执行或读取的域指令</w:instrText></w:r></w:p>`;
  const r = readDocxStructure(
    file(
      item("第一步骤") +
        item("第二步骤") +
        '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FE"/><w:t>发明</w:t></w:r></w:p>',
      { "word/numbering.xml": numbering },
    ),
  );
  assert.deepEqual(
    r.sourceBlocks.map((b) => b.text),
    ["1. 第一步骤", "2. 第二步骤", "☑发明"],
  );
  assert.deepEqual(r.visualReasons, []);
});

test("普通DOCX直接读取，Word转换不可用也能解析正文", async () => {
  const renderer = require("../../src/modules/disclosure/server/services/disclosure-parse/page-renderer.ts");
  const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  const originalRender = renderer.renderDisclosurePages,
    originalRecognize = visual.recognizeDisclosurePage;
  renderer.renderDisclosurePages = async () => {
    throw new Error("模拟Word转换失败");
  };
  visual.recognizeDisclosurePage = async () => {
    throw new Error("不应调用视觉模型");
  };
  try {
    const parsed = await parseDisclosureFile({
      fileName: "交底书.docx", buffer: file(body),
      multimodal: false, purpose: "search", extractKeywords: false,
    });
    assert.equal(parsed.parseMode, "text");
    assert.ok(parsed.sourceBlocks.length > 0);
    await assert.rejects(parseDisclosureFile({ fileName: "交底书.docx", buffer: file(body), multimodal: true }), /模拟Word转换失败/);
  } finally {
    renderer.renderDisclosurePages = originalRender;
    visual.recognizeDisclosurePage = originalRecognize;
  }
});

test("只识别实际引用的行内图片，忽略未引用media；成功结果缓存隔离用户", async () => {
  const buffer = file(body + `<w:p>${drawing()}</w:p>`, {
    ...imageParts,
    "word/media/unused.png": png,
  });
  const read = readDocxStructure(buffer);
  assert.equal(read.images.length, 1);
  assert.deepEqual(read.visualReasons, []);
  let calls = 0;
  const scope = crypto.randomUUID();
  const deps = {
    recognize: async () => {
      calls++;
      return {
        blocks: [{ kind: "figure", text: "温度传感器→控制器→阀门" }],
        unreadable: false,
      };
    },
    pages: async () => {
      throw new Error("不应整页渲染");
    },
  };
  const r = await extractDirectDocx(
    { fileName: "图.docx", buffer, cacheScope: scope },
    deps,
  );
  assert.equal(
    r.sourceBlocks.filter((b) => b.origin === "vision_observation").length,
    1,
  );
  assert.match(r.text, /非原文逐字转录/);
  assert.deepEqual(r.warnings, []);
  await extractDirectDocx(
    { fileName: "图.docx", buffer, cacheScope: scope },
    deps,
  );
  assert.equal(calls, 1);
  await extractDirectDocx(
    { fileName: "图.docx", buffer, cacheScope: scope + "other" },
    deps,
  );
  assert.equal(calls, 2);
});

test("无media的Word原生流程图也能触发页面补充，兼容分支不重复读取", async () => {
  const shapes =
    '<mc:AlternateContent><mc:Choice Requires="a"><w:drawing><wp:inline><a:graphic><a:graphicData><a:sp/></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent>';
  const buffer = file(body + `<w:p>${shapes}</w:p>`);
  assert.ok(readDocxStructure(buffer).visualReasons.length);
  let calls = 0;
  const result = await extractDirectDocx(
    { fileName: "流程.docx", buffer },
    {
      pages: async (input) => {
        calls++;
        assert.equal(input.allowPartial, true);
        return {
          text: "页面原文和图示",
          sourceBlocks: [
            {
              id: "page",
              text: "页面原文和图示",
              locator: "第1页",
              page: 1,
              origin: "native_text",
            },
          ],
          warnings: [],
          totalPages: 1,
        };
      },
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.totalPages, 1);
});

test("浮动和裁切图片保留页面上下文；图片资源缺失和不支持格式不静默跳过", () => {
  for (const image of [drawing("", "anchor"), drawing('<a:srcRect l="3000"/>')])
    assert.ok(
      readDocxStructure(file(`<w:p>${image}</w:p>`, imageParts)).visualReasons
        .length,
    );
  assert.ok(
    readDocxStructure(
      file(`<w:p>${drawing()}</w:p>`, {
        "word/_rels/document.xml.rels":
          imageParts["word/_rels/document.xml.rels"],
      }),
    ).visualReasons.includes("缺失的图片资源"),
  );
  assert.ok(
    readDocxStructure(
      file(`<w:p>${drawing()}</w:p>`, {
        ...imageParts,
        "word/media/image1.png": Buffer.from("unsupported EMF"),
      }),
    ).visualReasons.includes("需要页面渲染的图片格式"),
  );
});

test("图片失败不丢正文和其他图片，未完成内容传递到后续来源限制", async () => {
  const r = await extractDirectDocx(
    {
      fileName: "图.docx",
      buffer: file(body + `<w:p>${drawing()}</w:p>`, imageParts),
    },
    {
      recognize: async () => {
        throw Object.assign(new Error("unauthorized credential detail"), {
          status: 401,
        });
      },
    },
  );
  assert.match(r.text, /温差/);
  assert.ok(r.warnings.some((w) => /认证或权限/.test(w)));
  assert.ok(r.sourceLimitations.some((w) => /未完成识别/.test(w)));
  assert.ok(!r.warnings.join().includes("credential"));
});

test("复杂对象渲染失败仍保留原生文字；外部图片不会被下载或启动渲染器", async () => {
  const complex = file(
    body + `<w:p>${drawing("", "anchor")}</w:p>`,
    imageParts,
  );
  const result = await extractDirectDocx(
    { fileName: "图.docx", buffer: complex },
    {
      pages: async () => {
        throw new Error("converter missing");
      },
    },
  );
  assert.match(result.text, /温差/);
  assert.ok(result.warnings.length);
  assert.match(result.sourceLimitations.join(), /尚未完整识别/);
  const external = imageParts["word/_rels/document.xml.rels"].replace(
    'Target="media/image1.png"',
    'Target="https://external.invalid/private.png" TargetMode="External"',
  );
  const r = await extractDirectDocx(
    {
      fileName: "外链.docx",
      buffer: file(body + `<w:p>${drawing()}</w:p>`, {
        "word/_rels/document.xml.rels": external,
      }),
    },
    {
      pages: async () => {
        throw new Error("不应访问外部资源");
      },
    },
  );
  assert.match(r.text, /温差/);
  assert.ok(r.warnings.length);
});

test("页面补充部分失败时保留全部直接读取正文和其他成功图示，限制传给后续模型", async () => {
  const buffer = file(body + `<w:p>${drawing("", "anchor")}</w:p>`, imageParts);
  const result = await extractDirectDocx(
    { fileName: "图.docx", buffer },
    {
      pages: async () => ({
        text: "仅少量页面内容",
        totalPages: 2,
        warnings: ["第1页视觉识别未完成：超时"],
        sourceBlocks: [
          {
            id: "page2",
            text: "已识别图示关系",
            locator: "第2页",
            page: 2,
            origin: "vision_observation",
          },
        ],
      }),
    },
  );
  assert.match(result.text, /依据区域温差/);
  assert.match(result.text, /已识别图示关系/);
  assert.ok(
    result.sourceLimitations.some((w) => /第1页视觉识别未完成/.test(w)),
  );
});

test("第二张图片失败时第一张图结果不丢失；重试只调用失败图片", async () => {
  const sharp = require("sharp");
  const second = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "#00ff00" },
  })
    .png()
    .toBuffer();
  const parts = {
    ...imageParts,
    "word/media/image2.png": second,
    "word/_rels/document.xml.rels": imageParts[
      "word/_rels/document.xml.rels"
    ].replace(
      "</Relationships>",
      '<Relationship Id="img2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/></Relationships>',
    ),
  };
  const buffer = file(
    body +
      `<w:p>${drawing()}</w:p><w:p>${drawing().replace('r:embed="img"', 'r:embed="img2"')}</w:p>`,
    parts,
  );
  let fail = true;
  const calls = [0, 0],
    input = { fileName: "多图.docx", buffer, cacheScope: crypto.randomUUID() };
  const dependencies = {
    recognize: async (image) => {
      calls[image.page - 1]++;
      if (image.page === 2 && fail)
        throw Object.assign(new Error("auth"), { status: 401 });
      return {
        unreadable: false,
        blocks: [{ kind: "figure", text: `已识别图${image.page}` }],
      };
    },
  };
  const first = await extractDirectDocx(input, dependencies);
  assert.match(first.text, /已识别图1/);
  assert.match(first.text, /温差/);
  assert.equal(first.warnings.length, 1);
  fail = false;
  const retry = await extractDirectDocx(input, dependencies);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(retry.warnings, []);
  assert.match(retry.text, /已识别图2/);
});

test("拒绝损坏XML和DOCTYPE；namespace前缀改变时仍正确读取原文", () => {
  const zip = new AdmZip();
  zip.addFile(
    "word/document.xml",
    Buffer.from('<!DOCTYPE w:document [<!ENTITY x "text">]><w:document/>'),
  );
  assert.throws(() => readDocxStructure(zip.toBuffer()), /实体声明/);
  zip.updateFile(
    "word/document.xml",
    Buffer.from(`<w:document ${ns}><w:body><w:p></w:body></w:document>`),
  );
  assert.throws(() => readDocxStructure(zip.toBuffer()), /损坏/);
  zip.updateFile(
    "word/document.xml",
    Buffer.from(
      `<z:document xmlns:z="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><z:body><z:p><z:r><z:t>温度≤35℃</z:t></z:r></z:p></z:body></z:document>`,
    ),
  );
  assert.equal(readDocxStructure(zip.toBuffer()).text, "温度≤35℃");
});
