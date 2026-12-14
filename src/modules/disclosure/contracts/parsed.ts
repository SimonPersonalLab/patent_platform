import { z } from "zod";
import { normalizeInventionName } from "../domain/material-basic-info";

export const parsedDisclosureSchema = z.object({
  inventionName: z.string().transform(normalizeInventionName),
  technicalField: z.string(),
  backgroundTechnology: z.string(),
  technicalProblem: z.string(),
  technicalSolution: z.string(),
  // 兼容没有该字段的历史解析结果。
  protectionPoints: z.string().optional(),
  beneficialEffects: z.string(),
  // 报告确认后会写入完整的一级、二级特征，不能沿用旧的12条摘要限制。
  keyTechnicalFeatures: z.array(z.string()),
  searchKeywords: z.array(z.string()).max(15),
  ipcSuggestions: z
    .array(z.object({ code: z.string(), name: z.string() }))
    .max(6),
  sourceTextLength: z.number().int().nonnegative(),
  sourceBlocks: z.array(z.object({ id: z.string().min(1), text: z.string().min(1), locator: z.string().min(1), page: z.number().int().positive().optional(), origin: z.enum(["native_text", "vision_transcription", "vision_observation"]).optional(),
    tableContext: z.object({ tableId: z.string(), row: z.number().int().positive(), column: z.number().int().positive(), rowSpan: z.number().int().positive(), columnSpan: z.number().int().positive(), parentTableId: z.string().optional() }).optional(),
  })).optional(),
  parseMode: z.enum(["text", "multimodal"]).optional(),
  pageCount: z.number().int().positive().optional(),
  sourceLimitations: z.array(z.string().min(1).max(500)).max(10).optional(),
  parseWarnings: z.array(z.string()).max(10).optional(),
});

export type ParsedDisclosure = z.infer<typeof parsedDisclosureSchema>;
