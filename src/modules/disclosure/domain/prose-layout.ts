import { readFigureTitle } from "./figure-names";

const patentParagraph = /^(?:\[\d{4}\]|［[\d０-９]{4}］)/u;
const paragraphStart = /^(?:\[\d{4}\]|［[\d０-９]{4}］|[（(][\d一二三四五六七八九十]+[）)]|\d+[、．）)]|\d+\.(?!\d)|[一二三四五六七八九十]+[、．]|[•●▪]|[-*]\s|S\d+\s*[:：、])/u;
const heading = /^(?:技术领域|背景技术|发明内容|实用新型内容|技术方案|有益效果|附图说明|具体实施方式|权利要求书|说明书)\s*[:：]?$/u;
const tableOrPage = /\t|^\||^--\s*\d+\s+of\s+\d+\s*--$/u;

const isStandaloneLine = (line: string) =>
  heading.test(line) || tableOrPage.test(line) || !!readFigureTitle(line);

/** 清理复制或提取正文时留下的版面断行，并提供附图位置的精确换算。 */
export function reflowDisclosureProse(text: string, allowUnnumbered = false) {
  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  const lineBreaks = /[ \t\u3000]*(?:\r?\n[ \t\u3000]*)+/g;
  let lineStart = 0;
  let inPatentParagraph = patentParagraph.test(text.trimStart());

  const formatted = text.replace(lineBreaks, (separator: string, start: number) => {
    const end = start + separator.length;
    const previousLine = text.slice(lineStart, start).trim();
    const nextLineEnd = text.indexOf("\n", end);
    const nextLine = text.slice(end, nextLineEnd < 0 ? undefined : nextLineEnd).trimEnd();
    lineStart = end;

    const numbered = patentParagraph.test(nextLine);
    const standalone = isStandaloneLine(nextLine) || isStandaloneLine(previousLine);
    const blankLine = separator.indexOf("\n") !== separator.lastIndexOf("\n");
    const indent = /\n(?:\u3000| {2,})/u.test(separator);
    if (paragraphStart.test(nextLine) || standalone || blankLine || indent || !previousLine || !nextLine) {
      inPatentParagraph = numbered;
      return separator;
    }
    if (!inPatentParagraph && (!allowUnnumbered || /[。！？.!?]$/u.test(previousLine))) return separator;

    // 连续中文接回原句。英文词或数字之间仍保留一个空格。
    const replacement = /[\p{Script=Latin}\p{Nd}]$/u.test(previousLine) && /^[\p{Script=Latin}\p{Nd}]/u.test(nextLine) ? " " : "";
    edits.push({ start, end, replacement });
    return replacement;
  });

  return {
    text: formatted,
    mapOffset(offset: number) {
      let shift = 0;
      for (const { start, end, replacement } of edits) {
        if (offset <= start) break;
        if (offset < end) return start + shift + replacement.length;
        shift += replacement.length - (end - start);
      }
      return offset + shift;
    },
  };
}
