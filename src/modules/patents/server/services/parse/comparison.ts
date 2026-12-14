import { z } from "zod";

const evidenceSchema = z
  .object({
    patentIndex: z.number().int().min(1),
    quote: z.string().trim().min(12),
  })
  .strict();
export const commonPointSchema = z
  .object({
    conclusion: z.string().trim().min(1),
    evidence: z.array(evidenceSchema).min(2).max(10),
  })
  .strict();
export const comparisonDraftSchema = z
  .object({
    overview: z.string(),
    problems: z.array(commonPointSchema).max(5),
    solutions: z.array(commonPointSchema).max(5),
    effects: z.array(commonPointSchema).max(5),
    differences: z.array(z.string()).max(8),
  })
  .strict();

/** 只接受至少两篇材料都有可逐字定位的依据，不用文件名或模型概括代替原文。 */
export function hasValidComparisonQuotes(
  point: z.infer<typeof commonPointSchema>,
  sources: string[],
) {
  const normalize = (text: string) => text.replace(/\s+/g, "");
  return (
    new Set(point.evidence.map((item) => item.patentIndex)).size >= 2 &&
    point.evidence.every((item) => {
      const source = sources[item.patentIndex - 1];
      const quote = normalize(item.quote);
      return (
        quote.length >= 12 && !!source && normalize(source).includes(quote)
      );
    })
  );
}

export const comparisonAuditSchema = z
  .object({
    decisions: z
      .array(
        z
          .object({
            id: z.string(),
            supported: z.boolean(),
            reason: z.string(),
          })
          .strict(),
      )
      .max(15),
    overview: z.string(),
    differences: z.array(z.string()).max(8),
  })
  .strict();
