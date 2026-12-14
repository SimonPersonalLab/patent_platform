// 只规范导出排版，不改动草稿原文。
export function exportLines(text: string): string[] {
  const lines = text.replace(/[\u000b\u000c\u2028\u2029]/g, "\n")
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f\ufeff\u200b]/g, "")
    // 粘贴材料常用连续空格或制表符代替分段，导出时转换为真正的段落。
    .replace(/[ \u00a0\u2000-\u200a\u202f\u205f\u3000]{4,}|\t+/g, "\n")
    .split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  return lines.length ? lines : [""];
}

export const escapeWordXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// 将常见 Markdown 排版标记转换为 Word 原生段落和文字属性，保留技术符号。
export function exportParagraph(template: string, line: string): string {
  const heading = /^(?:#{1,6}\s+|\*\*[^*]+\*\*$|__[^_]+__$)/.test(line);
  let text = line.replace(/^#{1,6}\s+/, "").replace(/\s+#+$/, "");
  const bullet = /^[-+*]\s+/.test(text);
  if (bullet) text = text.replace(/^[-+*]\s+/, "• ");
  const pPr = `<w:pPr><w:keepNext w:val="${heading ? 1 : 0}"/><w:keepLines w:val="0"/><w:pageBreakBefore w:val="0"/><w:widowControl w:val="0"/><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="${heading ? 0 : 480}" w:firstLineChars="${heading ? 0 : 200}"/><w:jc w:val="${heading ? "left" : "both"}"/></w:pPr>`;
  const run = (content: string, bold = false) => `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${heading ? "黑体" : "宋体"}"/>${bold || heading ? "<w:b/>" : ""}<w:color w:val="000000"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t xml:space="preserve">${escapeWordXml(content)}</w:t></w:r>`;
  const runs: string[] = [];
  let offset = 0;
  for (const match of text.matchAll(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`/g)) {
    if (match.index! > offset) runs.push(run(text.slice(offset, match.index)));
    runs.push(run(match[1] ?? match[2] ?? match[3], !!(match[1] || match[2])));
    offset = match.index! + match[0].length;
  }
  if (offset < text.length || !runs.length) runs.push(run(text.slice(offset)));
  const opening = template.match(/^<w:p\b[^>]*>/)?.[0] || "<w:p>";
  return opening + pPr + runs.join("") + "</w:p>";
}

export function bodyParagraph(paragraph: string): string {
  return paragraph.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, properties => {
    const clean = properties.replace(/<w:(?:spacing|keepNext|keepLines|pageBreakBefore|snapToGrid)\b[^>]*\/>/g, "");
    const pagination = '<w:keepNext w:val="0"/><w:keepLines w:val="0"/><w:pageBreakBefore w:val="0"/>';
    const spacing = '<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="auto"/>';
    return clean.replace(/^(<w:pPr>(?:<w:pStyle\b[^>]*\/>)?)/, `$1${pagination}`)
      .replace(/(?=<w:(?:ind|jc|textAlignment|rPr)\b|<\/w:pPr>)/, spacing);
  });
}
