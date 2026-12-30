import { updateSuggestionsAfterEdit } from "./dependencies";
import { solutionTableIds } from "./solution-findings";
import type { ClipboardRows, DisclosureCommand, DisclosureState, DisclosureTable } from "../contracts";
import { isPastedTableSource, tableMarker } from "./disclosure-tables";

export class TableInputError extends Error {}

/** 浏览器仅提交单元格内容和跨度，列位置由服务端校验、重建。 */
export function pastedTable(id: string, rows: ClipboardRows): DisclosureTable {
  const occupiedUntil: number[] = [];
  let count = 0, length = 0, width = 0;
  const invalid = () => { throw new TableInputError("表格行列或合并区域不完整，请复制完整表格。"); };
  const grid = rows.map((row, index) => {
    let column = 0;
    const cells = row.map(({ text, rowSpan, columnSpan }) => {
      while (occupiedUntil[column] > index) column++;
      if (index + rowSpan > rows.length || column + columnSpan > 30) invalid();
      const start = column;
      for (; column < start + columnSpan; column++) {
        if (occupiedUntil[column] > index) invalid();
        occupiedUntil[column] = index + rowSpan;
      }
      count++;
      length += text.length;
      return { column: start + 1, columnSpan, rowSpan, paragraphs: [{ runs: [{ text }] }] };
    });
    if (index === 0) width = occupiedUntil.length;
    if (!width || width !== occupiedUntil.length || occupiedUntil.some(end => end <= index)) invalid();
    return { cells };
  });
  if (count > 2000 || length > 40000) throw new TableInputError("请将表格拆分为不超过 2000 个单元格、4 万字的部分后再粘贴。");
  if (!grid.some(row => row.cells.some(cell => cell.paragraphs[0].runs[0].text.trim())))
    throw new TableInputError("表格内容为空。");
  return { id, rows: grid };
}

/** 只修改当前章节的附表，不用表格内容替换正文或重置写作步骤。 */
export function updatePastedTables(state: DisclosureState, command: DisclosureCommand) {
  const section = command.section!;
  if (section === "technicalSolution" && state.problemDetection)
    state.problemDetection.tableIds ??= solutionTableIds(state);
  if (command.action === "paste-table") {
    const table = pastedTable(command.operationId, command.tableRows!);
    if (command.tableQualification) table.qualification = command.tableQualification;
    const sourceImage = state.images.find(image => image.id === command.imageId);
    if (command.imageId && !sourceImage) throw new TableInputError("原图片已移除，请刷新后重试。");
    const sourceId = "pasted-table:" + table.id;
    if (state.sources.some(source => source.tables?.some(item => item.id === table.id)))
      throw new TableInputError("表格已存在，请刷新查看。");
    if (state.sources.length >= 150) throw new TableInputError("材料数量已达上限，请先移除不需要的表格。");
    state.sources.push({ id: sourceId, label: sourceImage ? "已核对的图片表格：" + sourceImage.name : "粘贴的表格", text: tableMarker(table.id), tables: [table] });
    (state.tablePlacements ??= []).push({ section, sourceId, tableId: table.id });
  } else if (command.action === "remove-table") {
    const placement = state.tablePlacements?.find(item =>
      item.section === section && item.tableId === command.tableId && isPastedTableSource(item.sourceId));
    if (!placement) throw new TableInputError("未找到本章粘贴的表格，请刷新后重试。");
    state.tablePlacements = state.tablePlacements?.filter(item => item !== placement);
    state.sources = state.sources.filter(source => source.id !== placement.sourceId);
  }
  // 表格发生变化后，旧建议的依据可能已失效。
  updateSuggestionsAfterEdit(state, section);
}
