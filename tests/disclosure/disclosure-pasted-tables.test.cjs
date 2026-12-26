require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const AdmZip = require("adm-zip");
const { initialState, commandSchema, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
const { updatePastedTables, TableInputError } = require("../../src/modules/disclosure/domain/pasted-tables.ts");
const { tablesForSection, sectionWithTables, updateTablePlacements } = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
const { exportDisclosure } = require("../../src/modules/disclosure/server/export.ts");
const { extractDisclosureWritingMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");
const { extractDisclosureSections } = require("../../src/modules/disclosure/domain/material-sections.ts");
const { applyModelResult } = require("../../src/modules/disclosure/domain/quality.ts");

const { solutionDetectionStale } = require("../../src/modules/disclosure/domain/solution-findings.ts");
const section = "technicalSolution";
const cell = (text, rowSpan = 1, columnSpan = 1) => ({ text, rowSpan, columnSpan });
const rows = [
  [cell("工况", 2), cell("流量范围", 1, 2)],
  [cell("最小流量"), cell("最大流量")],
  [cell("稳定运行"), cell("5 L/min"), cell("20 L/min")],
];
const command = extra => commandSchema.parse({
  operationId: randomUUID(), baseVersion: 0, action: "paste-table", section, tableRows: rows, ...extra,
});

test("用户粘贴的表格随正文保存到原章节，采用提取材料后仍保留，Word 保留横、纵向合并", async () => {
  const state = initialState();
  state.writingStep = 2;
  state.sections[section] = "流量控制方案正文。";
  state.sections.beneficialEffects = "有益效果正文。";
  const issue = { section, severity: "warning", message: "方案问题检测：核对流量范围" };
  state.problemDetection = { sections: { ...state.sections }, issues: [issue] };
  const paste = command();
  updatePastedTables(state, paste);
  assert.deepEqual(state.problemDetection.issues, [issue]);
  assert.equal(solutionDetectionStale(state), true);
  assert.equal(state.writingStep, 2);
  const saved = stateSchema.parse(state);
  saved.tablePlacements = updateTablePlacements(saved, section, []);
  assert.equal(tablesForSection(saved, section).length, 1);
  assert.deepEqual(tablesForSection(saved, "techBackground"), []);
  assert.equal(sectionWithTables(saved, section),
    "流量控制方案正文。\n\n工况\t流量范围\t\n\t最小流量\t最大流量\n稳定运行\t5 L/min\t20 L/min");
  const word = new AdmZip(await exportDisclosure(saved, [], 1)).readAsText("word/document.xml");
  assert.match(word, /流量控制方案正文。[\s\S]*<w:tbl>[\s\S]*流量范围[\s\S]*20 L\/min[\s\S]*有益效果正文。/);
  assert.match(word, /<w:gridSpan w:val="2"\/>/);
  assert.match(word, /<w:vMerge w:val="restart"\/>/);
  assert.match(word, /<w:vMerge\/>/);
  assert.doesNotMatch(word, /交底书附表-|pasted-table:/);
  const remove = command({ action: "remove-table", tableRows: undefined, tableId: paste.operationId });
  assert.throws(() => updatePastedTables(saved, { ...remove, section: "beneficialEffects" }), TableInputError);
  updatePastedTables(saved, remove);
  assert.deepEqual(saved.sources, []);
  assert.deepEqual(saved.tablePlacements, []);
  assert.deepEqual(saved.problemDetection.issues, [issue]);
  assert.equal(solutionDetectionStale(saved), false);
  assert.equal(saved.sections[section], "流量控制方案正文。");
});

test("Word 回导时，附表中的章节名和备注作为单元格保留，不改变正文章节", async () => {
  const state = initialState();
  Object.assign(state.sections, {
    technicalSolution: "控制器根据温度传感器采集的温度调节水泵转速。",
    beneficialEffects: "有益效果详见下表。",
    protectionPoints: "温度传感器与水泵的联动控制。",
  });
  updatePastedTables(state, command({
    section: "beneficialEffects",
    tableRows: [[cell("列一"), cell("列二")], [cell("技术方案"), cell("控制工艺")], [cell("批次"), cell("[备注]待核对")]],
  }));
  const buffer = await exportDisclosure(state, [], 1);
  const material = await extractDisclosureWritingMaterial({ fileName: "交底书回导.docx", buffer });
  const next = initialState();
  next.sources = [{ id: "word", label: "交底书回导.docx", text: material.text, tables: material.tables }];
  const restored = applyModelResult(next, extractDisclosureSections(next), command({ action: "draft", tableRows: undefined }));
  assert.doesNotMatch(restored.sections.technicalSolution, /控制工艺/);
  assert.match(restored.sections.technicalSolution, /温度传感器采集/);
  assert.equal(tablesForSection(restored, "beneficialEffects").length, 1);
  assert.match(sectionWithTables(restored, "beneficialEffects"), /技术方案\t控制工艺\n批次\t\[备注\]待核对/);
  assert.deepEqual(tablesForSection(restored, "technicalSolution"), []);
});

test("移除操作不允许删除导入材料中的表格，重复标识不会覆盖已有表格", () => {
  const state = initialState();
  const paste = command();
  updatePastedTables(state, paste);
  state.sources[0].id = state.tablePlacements[0].sourceId = "upload";
  const before = structuredClone(state);
  assert.throws(() => updatePastedTables(state, paste), TableInputError);
  assert.throws(() => updatePastedTables(state, command({
    action: "remove-table", tableId: paste.operationId, tableRows: undefined,
  })), TableInputError);
  assert.deepEqual(state, before);
});

test("回导只有表格的技术方案，保留附表，不把数值或标记填入方案正文", async () => {
  const state = initialState();
  updatePastedTables(state, command());
  const material = await extractDisclosureWritingMaterial({
    fileName: "方案表格.docx", buffer: await exportDisclosure(state, [], 1),
  });
  const next = initialState();
  next.sources = [{ id: "word", label: "方案表格.docx", text: material.text, tables: material.tables }];
  const restored = applyModelResult(next, extractDisclosureSections(next), command({ action: "draft", tableRows: undefined }));
  assert.equal(tablesForSection(restored, "technicalSolution").length, 1);
  assert.match(sectionWithTables(restored, "technicalSolution"), /5 L\/min/);
  assert.equal(restored.sections.technicalSolution, "");
});

test("拒绝缺失、超限、越界合并和行列不齐的表格，不写入任务", () => {
  for (const args of [{ section: "inventionName" }, { tableRows: undefined }, { tableRows: [[cell("x", 0)]] },
    { action: "remove-table" }, { tableRows: [[cell("x\u0000")]] }, { tableRows: [[cell("x".repeat(3001))]] }])
    assert.throws(() => command(args));
  const state = initialState();
  for (const tableRows of [
    [[cell(" ")]], [[cell("a", 2)]], [[cell("a")], [cell("b"), cell("c")]],
    [[cell("a"), cell("b", 2)], [cell("c", 1, 2)]],
    [Array(14).fill(cell("a".repeat(3000)))], Array(100).fill(Array(21).fill(cell("x"))),
  ]) {
    assert.throws(() => updatePastedTables(state, command({ tableRows })), TableInputError);
    assert.deepEqual(state, initialState());
  }
});
