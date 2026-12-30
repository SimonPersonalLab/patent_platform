import { z } from "zod";
import type { DisclosureState } from "../contracts";

type Source = DisclosureState["sources"][number];
export type MaterialFragment = {
  id: number;
  start: number;
  end: number;
  text: string;
};
export type IndexedMaterialBatch = {
  document: Source;
  source: Source;
  fragments: MaterialFragment[];
};
const rangeSchema = z
  .array(
    z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }),
  )
  .max(40);
export const indexedExtractionSchema = z.object({
  basicInfo: z.object({
    inventionName: z.string(),
    contactPerson: z.string(),
    applicationType: z.string(),
    technicalField: z.string(),
  }),
  technicalSolutionRanges: rangeSchema,
  chapterRanges: z.object({
    techBackground: rangeSchema,
    beneficialEffects: rangeSchema,
    protectionPoints: rangeSchema,
  }),
});

/** 编号覆盖原文，不改写正文；数字小数点不作为句子边界。 */
export function indexMaterial(source: Source): MaterialFragment[] {
  const fragments: MaterialFragment[] = [];
  let start = 0;
  for (let index = 0; index < source.text.length; index++) {
    const boundary =
      /[。！？!?；;\n]/.test(source.text[index]) || index - start >= 599;
    if (!boundary || !source.text.slice(start, index + 1).trim()) continue;
    if (/[\uD800-\uDBFF]/.test(source.text[index])) continue;
    const end = index + 1;
    fragments.push({
      id: fragments.length + 1,
      start,
      end,
      text: source.text.slice(start, end),
    });
    start = end;
  }
  if (start < source.text.length) {
    const tail = source.text.slice(start);
    if (!tail.trim() && fragments.length) {
      fragments.at(-1)!.end = source.text.length;
      fragments.at(-1)!.text += tail;
    } else if (tail.trim())
      fragments.push({
        id: fragments.length + 1,
        start,
        end: source.text.length,
        text: tail,
      });
  }
  return fragments;
}

/** 普通材料完整分类；只有输入超过预算才按句段边界分批。 */
export function partitionMaterial(
  document: Source,
  fragments = indexMaterial(document),
  budget = 12000,
): IndexedMaterialBatch[] {
  const batches: IndexedMaterialBatch[] = [];
  let current: MaterialFragment[] = [];
  const flush = () => {
    if (!current.length) return;
    batches.push({
      document,
      source: {
        ...document,
        text: document.text.slice(current[0].start, current.at(-1)!.end),
      },
      fragments: current,
    });
    current = [];
  };
  for (const fragment of fragments) {
    if (
      current.length &&
      (fragment.end - current[0].start > budget || current.length >= 400)
    )
      flush();
    current.push(fragment);
  }
  flush();
  return batches;
}

export function indexedMaterialMessage(batch: IndexedMaterialBatch) {
  return {
    sourceId: batch.document.id,
    fragments: batch.fragments.map(({ id, text }) => ({ id, text })),
  };
}

/** 只允许当前分段的有效编号；未知、倒序或重叠选择整组拒绝，不接受模型正文。 */
export function decodeIndexedExtraction(
  batch: IndexedMaterialBatch,
  output: unknown,
  referenceRanges: Array<{ start: number; end: number }> = [],
) {
  const record =
    output && typeof output === "object"
      ? (output as Record<string, unknown>)
      : {};
  const resolve = (value: unknown, references: Array<{ start: number; end: number }> = []) => {
    const parsed = rangeSchema.safeParse(value);
    if (!parsed.success) return [];
    const byId = new Map(
      batch.fragments.map((fragment) => [fragment.id, fragment]),
    );
    const selected: Array<{ start: number; end: number }> = [];
    let previous = -1;
    for (const range of parsed.data) {
      const first = byId.get(range.from),
        last = byId.get(range.to);
      if (!first || !last || range.to < range.from || range.from <= previous)
        return [];
      if (
        range.to - range.from + 1 !==
        batch.fragments.filter(
          (fragment) => fragment.id >= range.from && fragment.id <= range.to,
        ).length
      )
        return [];
      const prior = selected.at(-1);
      if (prior && range.from === previous + 1) prior.end = last.end;
      else selected.push({ start: first.start, end: last.end });
      previous = range.to;
    }
    return selected
      .filter(({ start, end }) => !references.some(range => start < range.end && end > range.start))
      .map(({ start, end }) => ({
        sourceId: batch.document.id,
        quote: batch.document.text.slice(start, end).trim(),
      }))
      .filter((item) => item.quote);
  };
  const chapters =
    record.chapterRanges && typeof record.chapterRanges === "object"
      ? (record.chapterRanges as Record<string, unknown>)
      : {};
  return {
    basicInfo: record.basicInfo,
    technicalSolutionQuotes: resolve(record.technicalSolutionRanges, referenceRanges),
    chapterQuotes: {
      techBackground: resolve(chapters.techBackground),
      beneficialEffects: resolve(chapters.beneficialEffects),
      protectionPoints: resolve(chapters.protectionPoints),
    },
  };
}
