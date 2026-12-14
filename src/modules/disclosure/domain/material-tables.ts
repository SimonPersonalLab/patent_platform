import { isMaterialHeading } from "./material-sections";

export type MaterialTableCell = {
  column: number;
  text: string;
  columnSpan?: number;
  rowSpan?: number;
};

const headerLabel = /^(指标|对比指标|性能指标|对比项|比较项目|项目|名称|参数|参数名称|测试项目|试验项目|序号|步骤|工序|部件|特征|缺陷|条件|对象|metric|item|parameter|property|component|step)$/i;
const note = /[\[［【]\s*备注\s*[\]］】]/;
export const stripMaterialTableRemark = (text: string) => text.split(note, 1)[0].trim();
export type MaterialTableRenderer = (
  rows: MaterialTableCell[][],
  qualification: string,
  explicitHeader?: boolean,
) => string | undefined;

export function materialTableQualification(precedingText: string): string {
  const line = precedingText.trim().split(/\r?\n/).at(-1) || "";
  if (isMaterialHeading(line))
    return line.match(/[（(]([^（）()]+)[）)]\s*$/)?.[1] || "";
  return /^(?:(?:说明|注)\s*[：:]\s*)?(?:本表(?:为|采用|使用|所列)?\s*)?(?:示例数据|演示数据|仿真数据|预测数据)[^。]{0,160}[。]?$/.test(line)
    ? line.replace(/。$/, "") : "";
}

const clean = (text: string) => text.trim().replace(/[\r\n\t]+/g, " ");

export function identifyMaterialTable(rows: MaterialTableCell[][], explicitHeader = false) {
  const populated = rows.map(row => row.flatMap(cell => {
    const text = stripMaterialTableRemark(cell.text);
    return text ? [{ ...cell, text }] : [];
  }));
  if (!populated.some(row => row.length >= 2) &&
      !(explicitHeader && populated.filter(row => row.length).length >= 2)) return;
  // 交底书模板常用表格承载章节标题和填写框，保留其栏目边界。
  if (populated.some(([first, second]) => first &&
    (isMaterialHeading(first.text) || (second && /^\d+[.、]?$/.test(first.text) && isMaterialHeading(second.text))))) return;
  const first = populated[0];
  const hasHeaders = first.length >= 2 && first.every(cell => (cell.columnSpan ?? 1) === 1 && (cell.rowSpan ?? 1) === 1) &&
    (explicitHeader || headerLabel.test(clean(first[0].text).replace(/\s+/g, ""))) &&
    populated.slice(1).some(row => row.length > 0);
  const headerDescription = hasHeaders
    ? `原表按“${clean(first[0].text)}”分项，列出${first.slice(1).map(cell => `“${clean(cell.text)}”`).join("、")}。`
    : "";
  return {
    hasHeaders,
    introduction: headerDescription && headerDescription.length < 240 ? headerDescription : "以下为原材料所附表格。",
  };
}

/** PDF 的结构识别与文字层须在同一段逐字吻合后才能替换。 */
export function replaceEmbeddedMaterialTable(text: string, rows: string[][], render: MaterialTableRenderer): string {
  const signature = rows.flat().join("").replace(/\s/g, "");
  if (!signature) return text;
  let compact = "";
  const offsets: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (/\s/.test(text[index])) continue;
    compact += text[index];
    offsets.push(index);
  }
  const position = compact.indexOf(signature);
  if (position < 0 || position !== compact.lastIndexOf(signature)) return text;
  const start = offsets[position];
  const end = offsets[position + signature.length - 1] + 1;
  if (text.slice(text.lastIndexOf("\n", start - 1) + 1, start).trim()) return text;
  const before = text.slice(0, start).trimEnd();
  const reference = render(
    rows.map(row => row.map((cell, column) => ({ column: column + 1, text: cell }))),
    materialTableQualification(before),
  );
  return reference ? [before, reference, text.slice(end).trimStart()].filter(Boolean).join("\n\n") : text;
}

/** 旧版 Word 和 PDF 仅在制表符明确给出完整、等宽的列时恢复表格。 */
export function replaceDelimitedMaterialTables(text: string, render: MaterialTableRenderer): string {
  const lines = text.split(/\r?\n/);
  const result: string[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    const split = (row: string) => row.trimEnd().split("\t");
    const header = split(line);
    if (header.length < 2 || !header.every(cell => cell.trim()) ||
      !headerLabel.test(header[0].replace(/\s+/g, ""))) {
      result.push(line);
      index++;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && lines[end].includes("\t") &&
      !isMaterialHeading(lines[end].split("\t")[0])) end++;
    const group = lines.slice(index, end);
    const rows = group.map(split);
    const reference = rows.length > 1 && rows.every(row => row.length === header.length)
      ? render(
        rows.map(row => row.map((cell, column) => ({ column: column + 1, text: cell }))),
        materialTableQualification(result.findLast(item => item.trim()) || ""),
      )
      : undefined;
    result.push(...(reference ? [reference] : group));
    index = end;
  }
  return result.join("\n");
}
