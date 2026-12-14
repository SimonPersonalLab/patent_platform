import { z } from "zod";
import { parsedDisclosureSchema } from "@/modules/disclosure/contracts/parsed";
import { retrievalPlanSchema } from "./retrieval";

export const searchFormulaTemplateSchema = z.enum([
  "ipc-keywords",
  "keywords-only",
  "ipc-only",
]);

export const keywordRelationGroupSchema = z.object({
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(15),
  operator: z.enum(["AND", "OR"]),
});

export const searchFormulaStrategySchema = z.object({
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(15),
  ipcCodes: z.array(z.string().trim().min(1).max(30)).max(10),
  keywordGroups: z.array(keywordRelationGroupSchema).min(1).max(15),
  rationale: z.string().trim().max(1000),
  warnings: z.array(z.string().max(2000)).max(20).optional(),
  ipcDescriptions: z.record(z.string()).optional(),
});

export const searchFormulaWorkflowInputSchema = z.object({
  disclosure: parsedDisclosureSchema,
  template: searchFormulaTemplateSchema,
  keywords: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(15)
    .optional(),
  ipcCodes: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
});

export const searchFormulaWorkflowOutputSchema =
  searchFormulaWorkflowInputSchema.extend({
    strategy: searchFormulaStrategySchema.extend({
      topic: z.string().trim().min(1).max(300).optional(),
      keywords: z.array(z.string().trim().min(1).max(200)).max(15),
      keywordGroups: z.array(keywordRelationGroupSchema).max(15),
    }),
    generatedFormula: z.string().trim().max(2000),
    retrievalPlan: retrievalPlanSchema.optional(),
  }).superRefine((value, context) => {
    if (value.retrievalPlan?.mode !== "feature-semantic" && (!value.strategy.keywords.length || !value.strategy.keywordGroups.length || !value.generatedFormula))
      context.addIssue({ code: z.ZodIssueCode.custom, message: "检索式生成结果缺少关键词、分组或检索式" });
  });

export type SearchFormulaWorkflowOutput = z.infer<
  typeof searchFormulaWorkflowOutputSchema
>;
