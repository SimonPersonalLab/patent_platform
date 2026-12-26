require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const AdmZip = require("adm-zip");
const { initialState, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
const { pastedTable } = require("../../src/modules/disclosure/domain/pasted-tables.ts");
const {
  readTable,
  tableBatches,
  tableClaimIssues,
  tableQuantities,
  tableContext,
} = require("../../src/modules/disclosure/domain/table-evidence.ts");
const {
  updateTablePlacements,
  tableMarker,
  sectionWithTables,
} = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
const {
  inlineSection,
  remapTableOffsets,
} = require("../../src/modules/disclosure/domain/inline-image-layout.ts");
const { exportDisclosure } = require("../../src/modules/disclosure/server/export.ts");
const cell = (text, rowSpan = 1, columnSpan = 1) => ({ text, rowSpan, columnSpan });
const simple = (rows) =>
  pastedTable(
    randomUUID(),
    rows.map((row) => row.map((value) => cell(value))),
  );

test("合并表头完整标出单位和父列，跨行工况有来源，原始空格不补值", () => {
  const table = pastedTable(randomUUID(), [
    [cell("工况", 2), cell("压力（kPa）", 1, 2)],
    [cell("常规组"), cell("改进组")],
    [cell("低温", 2), cell("50"), cell("60")],
    [cell(""), cell("70")],
  ]);
  const original = structuredClone(table);
  const info = readTable(table, 2);
  assert.deepEqual(info.headers, ["工况", "压力（kPa） / 常规组", "压力（kPa） / 改进组"]);
  assert.match(info.data[1].line, /同R3C1=低温\t〔空〕\t70/);
  assert.equal(tableQuantities([info]).at(-1).unit, "kPa");
  assert.deepEqual(original, table);
});

test("150 行长表重复表头和限定，每行仅出现一次，最后一行可用于检测", () => {
  const table = simple([
    ["工况", "技术说明"],
    ...Array.from({ length: 150 }, (_, i) => ["工况" + i, "低温流量".repeat(24) + "尾项" + i]),
  ]);
  table.qualification = "示例数据，待实测";
  const batches = tableBatches(readTable(table, 1), 3000);
  assert.ok(batches.length > 4);
  assert.ok(
    batches.every(
      (item) => item.length <= 3000 && item.includes("示例数据，待实测") && item.includes("C2=技术说明"),
    ),
  );
  assert.equal(batches.join("\n").match(/^R\d+\t/gm).length, 150);
  assert.match(batches.at(-1), /尾项149$/);
  assert.match(tableContext([readTable(table, 1)]), /尾项149$/);
  assert.throws(() => tableBatches(readTable(table, 1), 100), /第2行/);
});

test("定量对照核实表号及坐标，拦截组别、符号、区间、单位和性质变化", () => {
  const table = simple([
    ["指标", "常规组", "改进组"],
    ["预热时间（min）", "20", "12"],
    ["工作温度", "-5～10℃", "-2～9℃"],
    ["偏差", "±5 mm", "±3 mm"],
    ["效率", "60%", "80%"],
  ]);
  table.qualification = "预测数据";
  const evidence = [readTable(table, 3)];
  assert.deepEqual(
    tableClaimIssues(evidence, "改进组预热时间为12分钟。改进组效率为80%。常规组工作温度为-5～10℃。"),
    [],
  );
  for (const claim of [
    "改进组预热时间为20分钟",
    "改进组预热时间为12秒",
    "改进组预热时间为-12分钟",
    "改进组偏差为3 mm",
    "常规组工作温度为-5～12℃",
    "改进组效率为60%",
    "改进组效率提高20%",
  ]) {
    const [message] = tableClaimIssues(evidence, claim);
    assert.match(message, /表3第\d+行第\d+列.*原值.*文中/, claim);
  }
  assert.match(tableClaimIssues(evidence, "改进组实测效率为80%。")[0], /实测/);
});

test("导入附表随段落移动，预览、Word 原位置和原始表格内容一致", async () => {
  const table = simple([
    ["性能", "数值"],
    ["速度", "25 m/s"],
  ]);
  const state = initialState(),
    section = "technicalSolution",
    sourceId = randomUUID();
  const quote = "段落开头。\n" + tableMarker(table.id) + "\n后续段落。";
  state.sources = [{ id: sourceId, label: "测试.docx", text: quote, tables: [table] }];
  state.tablePlacements = updateTablePlacements(state, section, [{ sourceId, quote }]);
  state.sections[section] = quote.replace(tableMarker(table.id), "");
  const after = "前置段落。\n" + state.sections[section];
  remapTableOffsets(state, section, state.sections[section], after);
  state.sections[section] = after;
  const saved = stateSchema.parse(state);
  const { text, items } = inlineSection(saved, section);
  assert.equal(text.slice(0, items[0].offset).trim(), "前置段落。\n段落开头。");
  assert.match(sectionWithTables(saved, section), /速度\t25 m\/s/);
  const word = new AdmZip(await exportDisclosure(saved, [], 1)).readAsText("word/document.xml");
  assert.match(word, /段落开头。[\s\S]*25 m\/s[\s\S]*后续段落。/);
  assert.doesNotMatch(word, /交底书附表-|同R\d+C\d+/);
});

test("截图识别必须完整且通过网格校验，模糊内容、跨行越界不得写入", () => {
  const {
    validateTableRecognition,
  } = require("../../src/modules/disclosure/server/services/image-detection/table.ts");
  const id = randomUUID();
  const valid = {
    complete: true,
    qualification: "估算",
    rows: [
      [cell("条件"), cell("结果")],
      [cell("低温"), cell("22")],
    ],
  };
  assert.deepEqual(validateTableRecognition(valid, id), valid);
  assert.throws(() => validateTableRecognition({ ...valid, complete: false }, id), /完整辨认/);
  assert.throws(
    () => validateTableRecognition({ ...valid, rows: [valid.rows[0], [cell("X", 3)]] }, id),
    /合并区域/,
  );
});

test("同一工况下按组别核对，不把条件列当作统计量，区分相对变化和百分点", () => {
  const table = pastedTable(randomUUID(), [
    [cell("工况"), cell("组别"), cell("效率（%）")],
    [cell("低温", 2), cell("甲组"), cell("60")],
    [cell("乙组"), cell("80")],
  ]);
  const info = [readTable(table, 1)];
  assert.deepEqual(tableClaimIssues(info, "低温下，乙组效率为80%。"), []);
  assert.match(tableClaimIssues(info, "低温下，乙组效率为60%。")[0], /第3行第3列.*80.*60/);
  assert.match(tableClaimIssues(info, "低温下效率为60%。")[0], /标明具体工况或组别/);
  assert.match(tableClaimIssues(info, "效率由60%提高至80%，提高20%。")[0], /33.3333%/);
  assert.deepEqual(tableClaimIssues(info, "效率由60%提高至80%，提高20个百分点。"), []);
  assert.match(tableClaimIssues(info, "效率由0%提高至80%，提高80%。")[0], /对照值为零/);
});
