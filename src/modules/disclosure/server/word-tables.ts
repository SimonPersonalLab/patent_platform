import type { DisclosureTable } from "../contracts";
import { defaultDisclosureTableBorder, disclosureTableCaption, layoutDisclosureTable } from "../domain/disclosure-tables";
import { escapeWordXml } from "./word-layout";

type Paragraph = DisclosureTable["rows"][number]["cells"][number]["paragraphs"][number];
type Borders = NonNullable<DisclosureTable["borders"]>;
function wordBorder(side: keyof Borders, border: NonNullable<Borders["top"]>): string {
  return border.style === "nil" ? `<w:${side} w:val="nil"/>`
    : `<w:${side} w:val="${border.style}" w:sz="${border.size}" w:color="${border.color}"/>`;
}

function wordTableParagraph({ align, runs }: Paragraph, keepNext = false): string {
  const properties = [
    keepNext ? "<w:keepNext/>" : "",
    '<w:spacing w:before="0" w:after="0"/>',
    align ? `<w:jc w:val="${align === "justify" ? "both" : align}"/>` : "",
  ].join("");
  const contents = runs.map(run => {
    const font = run.font && escapeWordXml(run.font);
    const formatting = [
      font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}"/>` : "",
      run.bold === undefined ? "" : `<w:b w:val="${Number(run.bold)}"/>`,
      run.italic === undefined ? "" : `<w:i w:val="${Number(run.italic)}"/>`,
      run.color ? `<w:color w:val="${run.color}"/>` : "",
      run.size ? `<w:sz w:val="${run.size}"/><w:szCs w:val="${run.size}"/>` : "",
      run.underline === undefined ? "" : `<w:u w:val="${run.underline ? "single" : "none"}"/>`,
      run.script ? `<w:vertAlign w:val="${run.script}"/>` : "",
    ].join("");
    const text = run.text.split(/(\r\n?|\n|\t)/).map(value => {
      if (value === "\t") return "<w:tab/>";
      if (/^[\r\n]/.test(value)) return "<w:br/>";
      return value ? `<w:t xml:space="preserve">${escapeWordXml(value)}</w:t>` : "";
    }).join("");
    return `<w:r>${formatting ? `<w:rPr>${formatting}</w:rPr>` : ""}${text}</w:r>`;
  }).join("");
  return `<w:p><w:pPr>${properties}</w:pPr>${contents}</w:p>`;
}

export function wordDisclosureTable(table: DisclosureTable): string {
  const { columns, rows } = layoutDisclosureTable(table);
  const borders = (["top", "left", "bottom", "right", "insideH", "insideV"] as const).map(side => {
    const border = table.borders ? table.borders[side] : defaultDisclosureTableBorder;
    return wordBorder(side, border ?? { ...defaultDisclosureTableBorder, style: "nil" });
  }).join("");
  const grid = columns.map(width => `<w:gridCol w:w="${width}"/>`).join("");
  const rowXml = rows.map(row => {
    const properties = (row.height ? `<w:trHeight w:val="${row.height}" w:hRule="atLeast"/>` : "") +
      (row.header ? "<w:tblHeader/>" : "");
    const cells = row.cells.map(({ column, columnSpan, cell, continuation }) => {
      const width = columns.slice(column - 1, column - 1 + columnSpan).reduce((sum, value) => sum + value, 0);
      const borders = (["top", "left", "bottom", "right"] as const).map(side => {
        const border = cell?.borders?.[side];
        return border ? wordBorder(side, border) : "";
      }).join("");
      const cellProperties = [
        `<w:tcW w:type="dxa" w:w="${width}"/>`,
        columnSpan > 1 ? `<w:gridSpan w:val="${columnSpan}"/>` : "",
        continuation ? "<w:vMerge/>" : (cell?.rowSpan ?? 1) > 1 ? '<w:vMerge w:val="restart"/>' : "",
        borders ? `<w:tcBorders>${borders}</w:tcBorders>` : "",
        cell?.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${cell.fill}"/>` : "",
        cell?.vertical ? `<w:vAlign w:val="${cell.vertical}"/>` : "",
      ].join("");
      const paragraphs = !continuation && cell?.paragraphs.map(paragraph => wordTableParagraph(paragraph)).join("");
      return `<w:tc><w:tcPr>${cellProperties}</w:tcPr>${paragraphs || "<w:p/>"}</w:tc>`;
    }).join("");
    return `<w:tr>${properties ? `<w:trPr>${properties}</w:trPr>` : ""}${cells}</w:tr>`;
  }).join("");
  const qualification = table.qualification ? wordTableParagraph({ runs: [{ text: table.qualification }] }, true) : "";
  return `${qualification}<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCaption w:val="${disclosureTableCaption}"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowXml}</w:tbl><w:p/>`;
}
