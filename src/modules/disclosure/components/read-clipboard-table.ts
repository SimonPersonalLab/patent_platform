import { clipboardRowsSchema, type ClipboardRows } from "../contracts";
import { pastedTable } from "../domain/pasted-tables";

const ignored = new Set(["head", "title", "style", "script", "noscript", "template", "xml", "meta", "link"]);
const media = new Set(["img", "svg", "picture", "video", "audio", "iframe", "object", "embed", "canvas"]);
const paragraphs = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6"]);

function cellText(cell: Element) {
  let text = "";
  let endOfParagraph = false;
  function visit(node: Node) {
    const tag = node.nodeName.toLowerCase();
    if (ignored.has(tag) || media.has(tag)) return;
    if (node.nodeType === 3) {
      const value = (node.nodeValue || "").replace(/\u00a0/g, " ");
      if (!value.trim() && (endOfParagraph || !text)) return;
      if (endOfParagraph && !text.endsWith("\n")) text += "\n";
      text += value;
      endOfParagraph = false;
    } else if (tag === "br") {
      text += "\n";
      endOfParagraph = false;
    } else if (node.nodeType === 1) {
      if (paragraphs.has(tag) && text) endOfParagraph = true;
      for (const child of Array.from(node.childNodes)) visit(child);
      if (paragraphs.has(tag)) endOfParagraph = true;
    }
  }
  visit(cell);
  return text.split("\n").map(line => line.trim()).join("\n").trim();
}

function span(cell: Element, name: "rowspan" | "colspan") {
  if (!cell.hasAttribute(name)) return 1;
  const raw = cell.getAttribute(name)?.trim() || "";
  if (!/^\d+$/.test(raw)) throw new Error("合并范围无效，请复制完整表格。");
  return Number(raw);
}

function htmlRows(html: string): ClipboardRows | null {
  // 模板内容始终留在非活动文档中。只读取文本和跨度，不挂载任何剪贴板节点。
  const template = document.createElement("template");
  template.innerHTML = html.replace(
    /^Version:[\d.]+\r?\n(?:(?:StartHTML|EndHTML|StartFragment|EndFragment|StartSelection|EndSelection|SourceURL):[^\n]*\n)+/i,
    "",
  );
  const tables: Element[] = [];
  function hasOtherContent(node: Node): boolean {
    if (node.nodeType === 3) return !!node.nodeValue?.trim();
    if (node.nodeType !== 1) return false;
    const tag = node.nodeName.toLowerCase();
    if (ignored.has(tag)) return false;
    if (tag === "table") {
      tables.push(node as Element);
      return false;
    }
    return media.has(tag) || Array.from(node.childNodes).some(hasOtherContent);
  }
  if (Array.from(template.content.childNodes).some(hasOtherContent) || !tables.length) return null;
  const [table] = tables;
  if (tables.length > 1 || table.getElementsByTagName("table").length)
    throw new Error("请一次复制一张表格，暂不支持嵌套表格。");
  if (table.getElementsByTagName("caption")[0]?.textContent?.trim()) return null;
  const rows = table.getElementsByTagName("tr");
  if (rows.length > 200) throw new Error("表格最多支持 200 行，请拆分后再粘贴。");
  return Array.from(rows, row => {
    const cells = Array.from(row.childNodes).filter((node): node is HTMLTableCellElement =>
      node.nodeType === 1 && /^(td|th)$/i.test(node.nodeName));
    if (cells.length > 30) throw new Error("表格最多支持 30 列，请拆分后再粘贴。");
    return cells.map(cell => ({
      text: cellText(cell),
      rowSpan: span(cell, "rowspan"),
      columnSpan: span(cell, "colspan"),
    }));
  });
}

function tabSeparatedRows(text: string): ClipboardRows | null {
  if (!text.includes("\t")) return null;
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (lines.length < 2 || !lines.every(line => line.includes("\t"))) return null;
  if (lines.length > 200) throw new Error("表格最多支持 200 行，请拆分后再粘贴。");
  const rows = lines.map(line => line.split("\t", 31));
  if (rows.some(row => row.length !== rows[0].length)) return null;
  if (rows[0].length > 30) throw new Error("表格最多支持 30 列，请拆分后再粘贴。");
  return rows.map(row => row.map(text => ({ text, rowSpan: 1, columnSpan: 1 })));
}

export function readClipboardTable(data: Pick<DataTransfer, "getData">): ClipboardRows | null {
  const html = data.getData("text/html") || "";
  const rows = /<table[\s>]/i.test(html)
    ? htmlRows(html)
    : /<(?:img|picture|video|audio|svg|object|iframe|embed|canvas)[\s>]/i.test(html)
      ? null : tabSeparatedRows(data.getData("text/plain") || "");
  if (!rows) return null;
  const parsed = clipboardRowsSchema.safeParse(rows);
  if (!parsed.success) {
    if (parsed.error.issues[0].path.at(-1) === "text")
      throw new Error("每个单元格最多支持 3000 字，请检查长度及特殊控制字符。");
    throw new Error("表格为空或合并范围无效，请复制完整表格，最多支持 200 行、30 列。");
  }
  // 和保存时共用跨度、行列完整性及总字数校验，提交时不携带单元格样式或地址。
  pastedTable("clipboard", parsed.data);
  return parsed.data;
}
