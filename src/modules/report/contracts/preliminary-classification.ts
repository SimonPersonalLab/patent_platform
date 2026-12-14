import { z } from "zod";

/** 只表示检索命中集合的程序初判，不能代替全文公开事实或最终X/Y/A。 */
export const preliminaryDocumentSchema = z.object({
  id: z.string(), category: z.enum(["X", "Y", "A", "UNDETERMINED"]),
  featureIds: z.array(z.string()), keywordFeatureIds: z.array(z.string()), semanticFeatureIds: z.array(z.string()),
  combinationDocumentIds: z.array(z.string()), missingFeatureIds: z.array(z.string()), reason: z.string(),
});
export const preliminaryClassificationSchema = z.object({
  method: z.literal("retrieval-feature-count"), featureIds: z.array(z.string()), retrievalComplete: z.boolean(),
  closestDocumentId: z.string().optional(),
  combinations: z.array(z.object({ documentIds: z.array(z.string()), closestDocumentId: z.string(), featureIds: z.array(z.string()), requiresReview: z.boolean() })),
  missingFeatureIds: z.array(z.string()), documents: z.array(preliminaryDocumentSchema).max(50),
});
export type PreliminaryClassification = z.infer<typeof preliminaryClassificationSchema>;
