require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const AdmZip = require("adm-zip");
const checkpoints = require("../../src/infrastructure/ai/preparation-checkpoint.ts");
const indexed = require("../../src/modules/disclosure/server/services/disclosure-parse/indexed-parser.ts");
const { parseDisclosureFile, parseDisclosureText } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const model = require("../../src/modules/report/server/feature-search-model.ts");
const { prepareFeatureExtractionPlan, generateFeatureSearchPlan, confirmFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");

const solution = "温度传感器检测电池温度并控制水泵调节流量。";
const lines = ["发明名称：温控", "技术方案：" + solution, "技术保护点：温差反馈调节。"];
const text = lines.join("\n");
const options = { purpose: "search", extractKeywords: false };
const paste = (body, cacheScope) => parseDisclosureText(body, { ...options, minimumTextLength: 20, cacheScope });
const upload = (fileName, buffer, cacheScope) => parseDisclosureFile({ ...options, fileName, buffer, cacheScope });
const paragraph = line => "<w:p><w:r><w:t>" + line + "</w:t></w:r></w:p>";
function docx(body) {
  const zip = new AdmZip();
  zip.addFile("word/document.xml", Buffer.from(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + "</w:body></w:document>"));
  return zip.toBuffer();
}

async function isolateCheckpoints(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-input-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const checkpoint = checkpoints.preparationCheckpoint;
  t.mock.method(checkpoints, "preparationCheckpoint", (stage, input, parse, run, opts) =>
    checkpoint(stage, input, parse, run, { ...opts, directory }));
  return path.basename(directory);
}

test("同一短方案用 Word、粘贴、TXT 只提取一次，复用检索式时引文指回本次材料", async t => {
  const scope = await isolateCheckpoints(t);
  const classify = t.mock.method(indexed, "parseIndexedMaterial");
  const calls = [];
  t.mock.method(model, "featureSearchJson", async (prompt, schema, stage) => {
    if (prompt.startsWith("你是独立的技术特征质量核验智能体")) {
      calls.push("review");
      return schema.parse({ updates: [], additions: [], removals: [], addedRelations: [] });
    }
    calls.push(stage);
    if (stage === "units") return schema.parse({ units: [{ text: solution, references: ["E2"] }] });
    if (stage === "hierarchy") return schema.parse({ features: [{ text: solution, hierarchyLevel: "L1", unitIds: ["U1"] }] });
    throw new Error("未预期的模型调用 " + stage);
  });
  assert.ok(text.length < 80 && solution.length >= 20);
  const word = await upload("方案.docx", docx(lines.map(paragraph).join("")), scope);
  const pasted = await paste(lines.join("\r\n \r\n  "), scope);
  const txt = await upload("方案.txt", Buffer.from("\uFEFF" + lines.join("\r")), scope);
  const breaks = await upload("软换行.docx", docx(paragraph(lines.join("</w:t><w:br/><w:t>"))), scope);
  assert.deepEqual(txt, pasted);
  assert.equal(classify.mock.callCount(), 1);
  assert.equal(word.sourceBlocks[1].locator, "DOCX段落2");
  assert.equal(word.sourceBlocks[1].origin, "native_text");
  assert.equal(breaks.sourceBlocks[1].locator, "DOCX段落1");
  assert.match(pasted.sourceBlocks[1].locator, /^提取文本段落2/);
  const formulas = new Set();
  for (const disclosure of [word, pasted, txt, breaks]) {
    assert.equal(disclosure.technicalSolution, solution);
    assert.equal(disclosure.sourceTextLength, text.length);
    const plan = await checkpoints.withPreparationCheckpointScope(scope, () => prepareFeatureExtractionPlan(disclosure));
    const [feature] = plan.targetStructure.features;
    assert.equal(feature.text, solution);
    assert.deepEqual(feature.citations, [{ sourceId: disclosure.sourceBlocks[1].id, quote: lines[1] }]);
    assert.equal(plan.targetStructure.sourceBlocks[1].locator, disclosure.sourceBlocks[1].locator);
    const generated = await generateFeatureSearchPlan(disclosure, plan,
      async (_, schema) => schema.parse({ features: [{ id: "F1", keywords: ["温度传感器", "水泵"] }] }), async () => new Map());
    const route = confirmFeatureSearchPlan(generated, disclosure).routes[0];
    assert.equal(route.keywordStatus, "ready");
    assert.deepEqual(route.keywords, ["温度传感器", "水泵"]);
    formulas.add(route.formula);
  }
  assert.equal(formulas.size, 1);
  assert.deepEqual(calls, ["units", "hierarchy", "review"]);
});

test("没有栏目标题的短方案按规范正文与用户复用，未显式给文件缓存键时不同文件仍隔离", async t => {
  const scope = await isolateCheckpoints(t);
  const parse = indexed.parseIndexedMaterial;
  const calls = [];
  t.mock.method(indexed, "parseIndexedMaterial", (body, _, opts) => parse(body, async (_prompt, fields) => {
    calls.push(body);
    return Object.fromEntries(fields.map(field => [field, field === "technicalSolution" ? [{ from: 1, to: 1 }] : []]));
  }, opts));
  const changed = solution.replace("电池", "电机");
  await checkpoints.withPreparationCheckpointScope(scope, async () => {
    const pasted = await paste(solution);
    assert.equal(pasted.technicalSolution, solution);
    assert.deepEqual(await upload("原文.txt", Buffer.from(solution)), pasted);
    assert.equal((await upload("新文.txt", Buffer.from(changed))).technicalSolution, changed);
  });
  await paste(solution, scope + "-other");
  assert.deepEqual(calls, [solution, changed, solution]);
});

test("检索统一拒绝少于 20 字的有效正文，完整交底书解析仍保留原长度限制", async () => {
  const short = "字".repeat(19);
  await assert.rejects(paste(short), /足够文本/);
  await assert.rejects(upload("短.txt", Buffer.from(short)), /足够文本/);
  await assert.rejects(upload("短.docx", docx(paragraph(short))), /足够文本/);
  await assert.rejects(parseDisclosureFile({ fileName: "完整.txt", buffer: Buffer.from(text), extractKeywords: false }), /足够文本/);
});

test("表格坐标与页面识别来源不被同文纯文本覆盖，短 PDF 也可进入检索", async t => {
  const scope = await isolateCheckpoints(t);
  await paste(text, scope);
  const table = "<w:tbl><w:tr><w:tc>" + paragraph(lines[1]) + "</w:tc></w:tr></w:tbl>";
  const word = await upload("表格.docx", docx(paragraph(lines[0]) + table + paragraph(lines[2])), scope);
  assert.equal(word.sourceBlocks[1].tableContext.column, 1);
  assert.equal(word.sourceBlocks[1].tableContext.row, 1);
  assert.match(word.sourceBlocks[1].locator, /第1行第1列/);
  assert.match(word.sourceLimitations[0], /表格坐标/);
  const visual = require("../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts");
  const sourceBlocks = [{ id: "page-1", text, page: 1, origin: "vision_transcription", locator: "第1页文字转录" }];
  t.mock.method(visual, "extractMultimodalDisclosure", async () => ({ sourceBlocks, text, totalPages: 1, warnings: ["页码需核对"] }));
  const pdf = await upload("方案.pdf", Buffer.from("pdf"), scope);
  assert.equal(pdf.technicalSolution, solution);
  assert.equal(pdf.parseMode, "multimodal");
  assert.deepEqual(pdf.sourceBlocks, sourceBlocks);
  assert.deepEqual(pdf.parseWarnings, ["页码需核对"]);
});
