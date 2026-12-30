import type { DisclosureTable, DisclosureState, SectionKey } from "../contracts";

// Word 表格的替代文字标题。回导时据此区分正文中的数据表与承载章节的模板表单。
export const disclosureTableCaption = "交底书数据表";

export const tableMarker = (id: string) => `【交底书附表-${id}】`;

export function withoutTableMarkers(text: string): string {
  return text.replace(/【交底书附表-[0-9a-f-]{36}】/gi, "");
}

export function tablePlacementsForQuotes(
  state: DisclosureState,
  section: SectionKey,
  quotes: DisclosureState["technicalSolutionQuotes"],
) {
  const placed = new Map<string, NonNullable<DisclosureState["tablePlacements"]>[number]>();
  let base = 0;
  for (const { sourceId, quote } of quotes || []) {
    const source = state.sources.find(item => item.id === sourceId);
    const inQuote = (source?.tables || []).map(table => ({ table, offset: quote.indexOf(tableMarker(table.id)) }))
      .filter(item => item.offset >= 0).sort((a, b) => a.offset - b.offset);
    for (const { table, offset } of inQuote) {
      const after = quote.slice(offset + tableMarker(table.id).length);
      const introduction = after.match(/^(?:以下为原材料所附表格。|原表按“[^。]{1,240}。”?)/)?.[0] || "";
      const textOffset = base + withoutTableMarkers(quote.slice(0, offset)).length + introduction.length;
      placed.set(table.id, { section, sourceId, tableId: table.id, textOffset });
    }
    base += withoutTableMarkers(quote).length + 1;
  }
  return [...placed.values()];
}

export function updateTablePlacements(
  state: DisclosureState,
  section: SectionKey,
  quotes: DisclosureState["technicalSolutionQuotes"],
): DisclosureState["tablePlacements"] {
  const placements = tablePlacementsForQuotes(state, section, quotes);
  if (!placements.length && !state.tablePlacements) return undefined;
  return [...(state.tablePlacements || []).filter(item =>
    item.section !== section || isPastedTableSource(item.sourceId)),
    ...placements.filter(item => !isPastedTableSource(item.sourceId))];
}

export const isPastedTableSource = (sourceId: string) => sourceId.startsWith("pasted-table:");

export function tablesForSection(state: DisclosureState, section: SectionKey) {
  return (state.tablePlacements || []).flatMap(placement => {
    if (placement.section !== section) return [];
    const table = state.sources.find(source => source.id === placement.sourceId)
      ?.tables?.find(item => item.id === placement.tableId);
    return table ? [table] : [];
  });
}

export function disclosureTableText(table: DisclosureTable): string {
  const { columns, rows } = layoutDisclosureTable(table);
  return rows.map(row => {
    const values = Array<string>(columns.length).fill("");
    for (const { cell, column, continuation } of row.cells) {
      if (!cell || continuation) continue;
      values[column - 1] = cell.paragraphs.map(p => p.runs.map(run => run.text).join("")).join(" ")
        .replace(/[\r\n\t]+/g, " ");
    }
    return values.join("\t");
  }).join("\n");
}

export function sectionWithTables(state: DisclosureState, section: SectionKey) {
  const text = state.sections[section];
  const tables = tablesForSection(state, section);
  if (!tables.length) return text;
  const appendix = tables.map(table =>
    [table.qualification, disclosureTableText(table)].filter(Boolean).join("\n")
  ).join("\n\n");
  return [text, appendix].filter(Boolean).join("\n\n");
}

export function disclosureMaterialLength(source: { text: string; tables?: DisclosureTable[] }) {
  let length = source.text.length;
  for (const table of source.tables || [])
    for (const row of table.rows)
      for (const cell of row.cells)
        for (const paragraph of cell.paragraphs)
          for (const run of paragraph.runs)
            length += run.text.length;
  return length;
}

type Cell = DisclosureTable["rows"][number]["cells"][number];
type GridCell = {
  column: number;
  columnSpan: number;
  cell?: Cell;
  continuation?: boolean;
};

/** HTML 自动跨行，Word 需要在后续每一行显式延续合并。 */
export function layoutDisclosureTable(table: DisclosureTable) {
  const widths = table.columns?.slice() || [];
  for (const row of table.rows)
    for (const cell of row.cells) {
      const end = cell.column + cell.columnSpan - 1;
      while (widths.length < end) widths.push(0);
    }
  const active = new Map<number, { cell: Cell; end: number }>();
  const rows = table.rows.map((row, index) => {
    const byColumn = new Map(row.cells.map(cell => [cell.column, cell]));
    const cells: GridCell[] = [];
    for (let column = 1; column <= widths.length;) {
      const above = active.get(column);
      const continuation = !!above && above.end > index;
      const cell = continuation ? above.cell : byColumn.get(column);
      const columnSpan = cell?.columnSpan ?? 1;
      cells.push({ column, columnSpan, cell, continuation });
      if (cell && !continuation && cell.rowSpan > 1)
        active.set(column, { cell, end: index + cell.rowSpan });
      column += columnSpan;
    }
    return { ...row, cells };
  });
  const fallbackWidth = Math.round(8500 / Math.max(1, widths.length));
  return { columns: widths.map(width => width || fallbackWidth), rows };
}

export const defaultDisclosureTableBorder = { color: "B7B7B7", size: 4, style: "single" } as const;
