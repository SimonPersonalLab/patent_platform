import { randomUUID } from "node:crypto";
import { disclosureTableSchema, type DisclosureTable } from "../contracts";
import { tableMarker } from "../domain/disclosure-tables";
import { identifyMaterialTable, stripMaterialTableRemark, type MaterialTableCell } from "../domain/material-tables";
import { cellCoordinates, type MaterialTableFormatting } from "./material-docx-tables";

export function createMaterialTableCollector() {
  const tables: DisclosureTable[] = [];
  function render(
    sourceRows: MaterialTableCell[][],
    qualification: string,
    explicitHeader?: boolean,
    formatting?: MaterialTableFormatting,
  ): string | undefined {
    const table = formatting?.isDisclosureTable
      ? { hasHeaders: !!explicitHeader, introduction: "" }
      : identifyMaterialTable(sourceRows, explicitHeader);
    if (!table) return;
    const coveredUntil = new Map<number, number>();
    const rows: DisclosureTable["rows"] = [];
    for (const [rowIndex, sourceRow] of sourceRows.entries()) {
      const cells: DisclosureTable["rows"][number]["cells"] = [];
      for (const sourceCell of sourceRow) {
        const { column, columnSpan = 1, rowSpan = 1 } = sourceCell;
        const text = formatting?.isDisclosureTable ? sourceCell.text.trim() : stripMaterialTableRemark(sourceCell.text);
        if ((coveredUntil.get(column) ?? 0) > rowIndex) {
          if (text) return;
          continue;
        }
        if (rowSpan > 1)
          for (let offset = 0; offset < columnSpan; offset++)
            coveredUntil.set(column + offset, rowIndex + rowSpan);
        const style = formatting?.cells.get(cellCoordinates(rowIndex + 1, column));
        const paragraphs = style && sourceCell.text.trim() === text
          ? style.paragraphs
          : text.split("\n").map(line => ({ runs: line ? [{ text: line }] : [] }));
        cells.push({ ...style, column, columnSpan, rowSpan, paragraphs });
      }
      const sourceStyle = formatting?.rows[rowIndex];
      rows.push({ ...sourceStyle, header: sourceStyle?.header || (rowIndex === 0 && table.hasHeaders), cells });
    }
    const result = disclosureTableSchema.safeParse({
      id: randomUUID(), qualification: qualification || undefined,
      columns: formatting?.columns, borders: formatting?.borders, rows,
    });
    if (!result.success) return;
    tables.push(result.data);
    return `${tableMarker(result.data.id)}${table.introduction}`;
  }
  return { tables, render };
}
