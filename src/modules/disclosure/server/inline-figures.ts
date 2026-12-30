import { randomUUID } from "node:crypto";
import type { DisclosureState } from "../contracts";
import { bodyParagraph, exportLines, exportParagraph } from "./word-layout";
import { inlineSection } from "../domain/inline-image-layout";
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
    const { text, items } = inlineSection(state, section);
    const marker = `DISCLOSURE_BODY_${randomUUID()}`;
    sections[section] = marker;
    return { section, marker, text, items };
  });
  return {
    sections,
    insert(document: string, figures: string[]) {
      if (figures.length !== fields.reduce((sum, field) => sum + field.items.filter(item => "index" in item).length, 0))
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
          const render = (text: string) => exportLines(text).map(line => exportParagraph(template, line)).join("");
          let cursor = 0, result = "";
          for (const item of field.items) {
            if (item.offset > cursor) result += render(field.text.slice(cursor, item.offset));
            result += "table" in item ? wordDisclosureTable(item.table) : figures[item.index];
            cursor = item.offset;
          }
          return result + (cursor < field.text.length || !result ? render(field.text.slice(cursor)) : "");
        },
      );
      if (inserted.size !== fields.length)
        throw new Error("模板正文位置缺失，无法导出图表");
      return result;
    },
  };
}
