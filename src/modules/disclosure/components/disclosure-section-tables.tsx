import type { DisclosureState, DisclosureTable, SectionKey } from "../contracts";
import { Button } from "@/shared/ui/button";
import { defaultDisclosureTableBorder, isPastedTableSource, layoutDisclosureTable, tablesForSection } from "../domain/disclosure-tables";

type Border = NonNullable<NonNullable<DisclosureTable["borders"]>["top"]>;

function cssBorder(border: Border | undefined) {
  if (!border || border.style === "nil") return "none";
  return `${border.size / 8}pt ${border.style === "single" ? "solid" : border.style} #${border.color}`;
}

export function MaterialTable({ table }: { table: DisclosureTable }) {
  const { rows, columns } = layoutDisclosureTable(table);
  const width = columns.reduce((sum, column) => sum + column, 0);
  const border = (side: keyof NonNullable<DisclosureTable["borders"]>) =>
    table.borders ? table.borders[side] : defaultDisclosureTableBorder;
  return (
    <div className="my-3 max-w-full overflow-x-auto">
      <table className="w-full table-fixed border-collapse text-sm" style={{ background: "white", color: "black" }}>
        {table.qualification && <caption className="mb-2 whitespace-pre-wrap text-left text-foreground">{table.qualification}</caption>}
        <colgroup>
          {columns.map((column, index) => <col key={index} style={{ width: `${column / width * 100}%` }} />)}
        </colgroup>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} style={{ height: row.height ? `${row.height / 20}pt` : undefined }}>
              {row.cells.filter(item => !item.continuation).map(({ column, columnSpan, cell }) => {
                const Tag = row.header ? "th" : "td";
                const rowSpan = cell?.rowSpan ?? 1;
                return (
                  <Tag key={column} colSpan={columnSpan} rowSpan={rowSpan}
                    className="px-2 py-1 text-left font-normal [overflow-wrap:anywhere]"
                    style={{
                      borderTop: cssBorder(cell?.borders?.top ?? border(rowIndex === 0 ? "top" : "insideH")),
                      borderBottom: cssBorder(cell?.borders?.bottom ?? border(rowIndex + rowSpan >= rows.length ? "bottom" : "insideH")),
                      borderLeft: cssBorder(cell?.borders?.left ?? border(column === 1 ? "left" : "insideV")),
                      borderRight: cssBorder(cell?.borders?.right ?? border(column + columnSpan > columns.length ? "right" : "insideV")),
                      backgroundColor: cell?.fill ? `#${cell.fill}` : undefined,
                      verticalAlign: cell?.vertical === "center" ? "middle" : cell?.vertical ?? "top",
                    }}>
                    {cell?.paragraphs.map((paragraph, index) => (
                      <p key={index} className="whitespace-pre-wrap" style={{ textAlign: paragraph.align }}>
                        {paragraph.runs.length ? paragraph.runs.map((run, runIndex) => {
                          const Text = run.script === "superscript" ? "sup" : run.script === "subscript" ? "sub" : "span";
                          return <Text key={runIndex} style={{
                            fontFamily: run.font ? `${JSON.stringify(run.font)}, serif` : undefined,
                            fontSize: run.size && `${run.size / (run.script ? 3 : 2)}pt`,
                            color: run.color ? `#${run.color}` : undefined,
                            fontWeight: run.bold ? "bold" : undefined,
                            fontStyle: run.italic ? "italic" : undefined,
                            textDecoration: run.underline ? "underline" : undefined,
                          }}>{run.text}</Text>;
                        }) : <br />}
                      </p>
                    ))}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DisclosureSectionTables({ state, section, disabled, onRemove }: {
  state: DisclosureState;
  section: SectionKey;
  disabled?: boolean;
  onRemove?: (id: string) => void;
}) {
  const warnings = state.issues.filter(item => item.section === section && item.message.startsWith("附表核对"));
  return <>
    {warnings.map(item => <p className="break-words text-sm text-destructive" role="status" key={item.message}>{item.message}</p>)}
    {tablesForSection(state, section).map(table => (
    <div key={table.id} className="min-w-0">
      <p className="text-sm text-muted-foreground">表{(state.tablePlacements?.findIndex(item => item.section === section && item.tableId === table.id) ?? 0) + 1} · {table.rows.length} 行</p>
      <MaterialTable table={table} />
      {onRemove && state.tablePlacements?.some(item =>
        item.section === section && item.tableId === table.id && isPastedTableSource(item.sourceId)
      ) && (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onRemove(table.id)}>
          移除表格
        </Button>
      )}
    </div>
  ))}</>;
}
