import { tablesForSection } from "./disclosure-tables";
import type { DisclosureState, DisclosureTable, SectionKey } from "../contracts";
import { readFigureTitle, normalizeFigureName } from "./figure-names";
import { solutionRevisions } from "./solution-revisions";

export function imageTextAnchor(image: DisclosureState["images"][number], index: number, text: string): number | undefined {
  if (image.textOffset !== undefined) return Math.min(image.textOffset, text.length);
  // PDF 和旧版 Word 的提取结果只有图序，缺少图片在正文中的位置。
  if (image.sourceFigureNumber !== undefined || /^(?:PDF附图-|DOC内嵌图像)/.test(image.name)) return undefined;
  const caption = normalizeFigureName(image.caption);
  if (!caption) return undefined;
  const number = index + 1;
  let anchor: number | undefined;
  let start = 0;
  // 正文引用可能只是在讨论某张图。只有唯一的独立图题才作为自动定位依据。
  for (const line of text.split("\n")) {
    const title = readFigureTitle(line);
    if (title?.number === number && title.name === caption) {
      if (anchor !== undefined) return undefined;
      anchor = start + line.length;
    }
    start += line.length + 1;
  }
  return anchor;
}

export function imageTextOffset(image: DisclosureState["images"][number], index: number, text: string): number {
  return imageTextAnchor(image, index, text) ?? text.length;
}

/** 展示/导出时由图片统一输出图题；仅去除名称完全匹配的独立原文图题。 */
export function inlineBodyWithoutDuplicateCaptions(text: string, images: DisclosureState["images"]) {
  const names = new Set(images.map(image => normalizeFigureName(image.caption)).filter(Boolean));
  const removed: Array<{ start: number; end: number; name: string }> = [];
  let cursor = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const title = readFigureTitle(line.replace(/[\r\n]+$/, ""));
    if (title && names.has(title.name)) removed.push({ start: cursor, end: cursor + line.length, name: title.name });
    cursor += line.length;
  }
  const adjusted = images.map((image, index) => {
    if (image.textOffset === undefined && !removed.some(range => range.name === normalizeFigureName(image.caption))) return image;
    const offset = imageTextAnchor(image, index, text);
    if (offset === undefined) return image;
    return { ...image, textOffset: offset - removed.reduce((sum, range) => sum + Math.max(0, Math.min(offset, range.end) - range.start), 0) };
  });
  cursor = 0;
  const parts: string[] = [];
  for (const range of removed) { parts.push(text.slice(cursor, range.start)); cursor = range.end; }
  parts.push(text.slice(cursor));
  return { text: parts.join(""), images: adjusted,
    adjustedOffset: (offset: number) => offset - removed.reduce((sum, range) =>
      sum + Math.max(0, Math.min(offset, range.end) - range.start), 0),
  };
}

export function moveImageOffset(offset: number, start: number, end: number, replacementLength: number): number {
  return offset <= start ? offset : offset >= end ? offset + replacementLength - (end - start) : start + replacementLength;
}

export function remapImageOffsets<T extends { textOffset?: number }>(images: T[], before: string, after: string): T[] {
  if (before === after) return images;
  const parts = solutionRevisions(before, after);
  return images.map(image => {
    if (image.textOffset === undefined) return image;
    const target = Math.min(image.textOffset, before.length);
    let oldPosition = 0, newPosition = 0;
    for (const part of parts) {
      if (part.kind === "added") { newPosition += part.text.length; continue; }
      if (oldPosition + part.text.length >= target)
        return { ...image, textOffset: Math.min(after.length, newPosition + (part.kind === "unchanged" ? target - oldPosition : 0)) };
      oldPosition += part.text.length;
      if (part.kind === "unchanged") newPosition += part.text.length;
    }
    return { ...image, textOffset: after.length };
  });
}

export function remapTableOffsets(state: DisclosureState, section: SectionKey, before: string, after: string) {
  const placements = state.tablePlacements?.filter(item => item.section === section && item.textOffset !== undefined);
  if (!placements?.length) return;
  const updated = remapImageOffsets(placements, before, after);
  placements.forEach((placement, index) => { placement.textOffset = updated[index].textOffset; });
}

/** 文档预览与 Word 使用相同的正文、图题去重和图表顺序。未记录位置的历史附表仍放在章末。 */
export function inlineSection(state: DisclosureState, section: SectionKey) {
  const original = state.sections[section];
  const prepared = inlineBodyWithoutDuplicateCaptions(original,
    state.images.filter(image => (image.section || "technicalSolution") === section));
  const items: ({ offset: number } & ({ index: number } | { table: DisclosureTable }))[] =
    prepared.images.map(image => {
      const index = state.images.findIndex(item => item.id === image.id);
      return { index, offset: imageTextOffset(image, index, prepared.text) };
    });
  for (const table of tablesForSection(state, section)) {
    const sourceOffset = state.tablePlacements?.find(item => item.section === section && item.tableId === table.id)?.textOffset;
    const offset = prepared.adjustedOffset(Math.min(sourceOffset ?? original.length, original.length));
    items.push({ table, offset });
  }
  return { text: prepared.text, items: items.sort((a,b) => a.offset - b.offset) };
}
