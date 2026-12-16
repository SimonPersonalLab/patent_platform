import {
  materialTableQualification,
  type MaterialTableCell,
  type MaterialTableRenderer,
} from "../domain/material-tables";
import type { DisclosureTable } from "../contracts";
import { readDocxStructure } from "./services/disclosure-parse/docx-structure";

type CellFormatting = Pick<DisclosureTable["rows"][number]["cells"][number], "fill" | "vertical" | "borders" | "paragraphs">;
export type MaterialTableFormatting = {
  isDisclosureTable?: boolean;
  columns?: DisclosureTable["columns"];
  borders?: DisclosureTable["borders"];
  rows: Array<Pick<DisclosureTable["rows"][number], "header" | "height">>;
  cells: Map<string, CellFormatting>;
};
export type DocxTableRenderer = (...args: [...Parameters<MaterialTableRenderer>, formatting?: MaterialTableFormatting]) => string | undefined;
export const cellCoordinates = (row: number, column: number) => `${row}:${column}`;

export function replaceDocxMaterialTables(input: Buffer | ReturnType<typeof readDocxStructure>, render: DocxTableRenderer): string | undefined {
  const { sourceBlocks, cells, tablesWithHeader, tableFormatting, cellFormatting } = Buffer.isBuffer(input)
    ? readDocxStructure(input, true)
    : input;
  if (!cells.length) return;
  const tableRows = new Map<string, Map<number, MaterialTableCell[]>>();
  const cellTexts = new Map<string, string[]>();
  const tableSizes = new Map<string, number>();
  const cellKey = (tableId: string, row: number, column: number) => `${tableId}:${cellCoordinates(row, column)}`;
  const formats = new Map<string, MaterialTableFormatting["cells"]>();
  for (const block of sourceBlocks) {
    const context = block.tableContext;
    if (!context) continue;
    const { tableId, row, column } = context;
    const key = cellKey(tableId, row, column);
    if (!cellTexts.has(key)) cellTexts.set(key, []);
    cellTexts.get(key)!.push(block.text);
    tableSizes.set(tableId, (tableSizes.get(tableId) ?? 0) + 1);
  }
  for (const cell of cells) {
    const { tableId, row, column, rowSpan, columnSpan } = cell;
    if (!tableRows.has(tableId)) tableRows.set(tableId, new Map());
    const rows = tableRows.get(tableId)!;
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row)!.push({
      column, rowSpan, columnSpan,
      text: cellTexts.get(cellKey(tableId, row, column))?.join("\n") || "",
    });
    const format = cellFormatting.get(cell);
    if (format) {
      if (!formats.has(tableId)) formats.set(tableId, new Map());
      formats.get(tableId)!.set(cellCoordinates(row, column), format);
    }
  }

  const paragraphs: string[] = [];
  let converted = false;
  for (let index = 0; index < sourceBlocks.length;) {
    const block = sourceBlocks[index];
    const tableId = block.tableContext?.tableId;
    if (!tableId) {
      paragraphs.push(block.text);
      index++;
      continue;
    }
    let end = index + 1;
    while (sourceBlocks[end]?.tableContext?.tableId === tableId) end++;
    // 外层表格被嵌套表格打断时，保留两者在正文中的先后次序。
    const layout = tableFormatting.get(tableId);
    const reference = end - index === tableSizes.get(tableId)
      ? render(
        [...tableRows.get(tableId)!.values()],
        materialTableQualification(paragraphs.at(-1) || ""),
        tablesWithHeader.has(tableId),
        layout ? { ...layout, cells: formats.get(tableId)! } : undefined,
      )
      : undefined;
    if (reference) {
      paragraphs.push(reference);
      converted = true;
    } else {
      paragraphs.push(...sourceBlocks.slice(index, end).map(item => item.text));
    }
    index = end;
  }
  return converted ? paragraphs.join("\n\n") : undefined;
}
