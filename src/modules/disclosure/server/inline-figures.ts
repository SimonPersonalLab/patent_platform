import { randomUUID } from "node:crypto";
import type { DisclosureState } from "../contracts";
import { bodyParagraph, exportLines, exportParagraph } from "./word-layout";
import { imageTextOffset, inlineBodyWithoutDuplicateCaptions } from "../domain/inline-image-layout";
import { tablesForSection } from "../domain/disclosure-tables";
import { wordDisclosureTable } from "./word-tables";

// 预览与导出共用技术方案内的图文定位规则。
const bodySections = [
  "techBackground",
  "technicalSolution",
  "beneficialEffects",
  "protectionPoints",
] as const;

export function prepareDisclosureFigures(state: DisclosureState) {
  const sections = { ...state.sections };
  const fields = bodySections.map(section => {
    const images = state.images.filter(image => (image.section || "technicalSolution") === section);
    const cleaned = inlineBodyWithoutDuplicateCaptions(state.sections[section], images);
    const marker = `DISCLOSURE_BODY_${randomUUID()}`;
    sections[section] = marker;
    const lines: string[] = [];
    const locations = new Map<number, number>();
    let cursor = 0;
    for (const image of [...cleaned.images].sort((a,b) =>
      imageTextOffset(a, state.images.findIndex(item => item.id === a.id), cleaned.text) -
      imageTextOffset(b, state.images.findIndex(item => item.id === b.id), cleaned.text))) {
      const index = state.images.findIndex(item => item.id === image.id);
      const offset = imageTextOffset(image, index, cleaned.text);
      if (offset > cursor || !lines.length) lines.push(...exportLines(cleaned.text.slice(cursor, offset)));
      locations.set(index, lines.length - 1);
      cursor = offset;
    }
    if (cursor < cleaned.text.length || !lines.length) lines.push(...exportLines(cleaned.text.slice(cursor)));
    return { section, marker, lines, locations };
  });
  return {
    sections,
    insert(document: string, figures: string[]) {
      if (figures.length !== fields.reduce((sum, field) => sum + field.locations.size, 0))
        throw new Error("附图位置不完整，无法导出");
      const inserted = new Set<string>();
      const result = document.replace(
        /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g,
        (paragraph) => {
          const field = fields.find(({ marker }) =>
            paragraph.includes(`>${marker}</w:t>`),
          );
          if (!field) return paragraph;
          inserted.add(field.section);
          // 每行独立成段并继承模板样式，图片段落留在同一正文单元格内。
          const template = bodyParagraph(paragraph.replace(
            /\s+w14:(?:paraId|textId)="[^"]*"/g,
            "",
          ));
          const prose = field.lines
            .map((line, lineIndex) => {
              const text = exportParagraph(template, line);
              return text + figures
                .filter((_, index) => field.locations.get(index) === lineIndex)
                .join("");
            })
            .join("");
          return prose + tablesForSection(state, field.section).map(wordDisclosureTable).join("");
        },
      );
      if (inserted.size !== fields.length)
        throw new Error("模板正文位置缺失，无法导出图表");
      return result;
    },
  };
}
