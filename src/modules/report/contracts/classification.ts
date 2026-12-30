import { z } from "zod";

export const referenceSchema = z.object({
  id: z.string().min(1),
  publicationNumber: z.string().optional(),
  pubDate: z.string().optional(),
  abstract: z.string().max(20_000).default(""),
  claims: z.string().max(80_000).default(""),
  description: z.string().max(120_000).default(""),
  drawings: z.string().max(40_000).default(""),
  availableSections: z
    .array(z.enum(["claims", "description", "drawings"]))
    .default([]),
});
export const documentClassificationInputSchema = z.object({
  targetText: z.string().trim().min(20).max(50_000),
  targetClaimsText: z.string().trim().max(80_000).optional(),
  referenceText: z.string().trim().min(20).max(50_000),
  otherReferences: z.array(referenceSchema).max(50).default([]),
});
export const metricsSchema = z.object({
  coverageRate: z.number().min(0).max(100),
  weightedCoverageRate: z.number().min(0).max(100),
  innovationOverlap: z.boolean(),
  combinationRequired: z.boolean(),
  combinedCoverageRate: z.number().min(0).max(100),
  motivationScore: z.enum(["High", "Low"]),
  combinationDocumentIds: z.array(z.string()),
  motivationReason: z.string(),
  closestDocumentId: z.string().optional(),
  featureGapIds: z.array(z.string()).default([]),
});
export const decisionAuditSchema = z.object({
  factualAnalysis: z.literal("completed"),
  ruleRelationship: z.enum(["X", "Y", "A", "EXCLUDE", "REVIEW_REQUIRED", "NONE"]),
  verification: z.enum(["yes", "no"]),
  verificationReason: z.string().max(240).optional(),
  verifiedByThreeAgents: z.boolean(),
});
export const comparisonSummarySchema = z.object({
  similarities: z.string().trim().max(240),
  differences: z.string().trim().max(240),
});
export const yCombinationAnalysisSchema = z.object({
  status: z.enum(["SUPPORTED", "NOT_SUPPORTED", "UNRESOLVED", "NOT_EVALUATED"]),
  reason: z.string().trim().min(1),
});
export const classificationReasoningSchema = z.object({
  aRelevanceReason: z.string().optional(),
  yCombinationAnalysis: yCombinationAnalysisSchema.optional(),
  unresolvedKeyIssues: z.array(z.string()),
});
export const documentClassificationResultSchema = z.object({
  category: z.enum(["X", "Y", "A", "EXCLUDE", "REVIEW_REQUIRED"]),
  subtype: z
    .enum([
      "X_NOVELTY",
      "X_INVENTIVENESS",
      "Y_COMBINATION",
      "A_PARTIAL",
      "A_BACKGROUND",
      "EXCLUDE",
      "REVIEW_REQUIRED",
    ])
    .optional(),
  confidence: z.enum(["高", "中", "低"]),
  conclusion: z.string(),
  comparisonSummary: comparisonSummarySchema.optional(),
  featureMappings: z.array(
    z.object({
      targetFeature: z.string(),
      referenceDisclosure: z.string(),
      assessment: z.enum(["已披露", "未披露", "部分披露"]),
    }),
  ),
  metrics: metricsSchema.optional(),
  decisionAudit: decisionAuditSchema.optional(),
  evidenceChain: z
    .object({
      abstractScreening: z.enum(["进入深度比对", "摘要不相关", "摘要不足"]),
      abstractReason: z.string(),
      claimComparison: z.enum(["已完成", "缺少权利要求", "未进入"]),
      fullTextVerification: z.enum(["已完成", "材料不足", "未进入"]),
      availableSections: z.array(z.enum(["claims", "description", "drawings"])),
    })
    .optional(),
  requiresHumanReview: z.boolean().default(false),
  candidateCategory: z.enum(["X", "Y", "A", "EXCLUDE", "REVIEW_REQUIRED"]).optional(),
  judgmentPath: z.enum(["X_NOVELTY", "X_INVENTIVENESS", "Y_COMBINATION", "A_BACKGROUND", "IRRELEVANT"]).optional(),
  classificationReasoning: classificationReasoningSchema.optional(),
  ruleValidation: z.object({
    version: z.string(), status: z.enum(["PASS", "REVIEW_REQUIRED"]), errors: z.array(z.string()),
    dateStatus: z.enum(["PASS", "UNKNOWN", "SPECIAL_RECHECK", "NOT_APPLICABLE"]),
    featureCoverageRate: z.number().min(0).max(100), relationCoverageRate: z.number().min(0).max(100), evidenceCompletenessRate: z.number().min(0).max(100),
  }).optional(),
  riskFlags: z.array(z.string()).default([]),
  reviewNote: z.string(),
});
export type DocumentClassificationInput = z.input<
  typeof documentClassificationInputSchema
>;
export type DocumentClassificationResult = z.infer<
  typeof documentClassificationResultSchema
>;

// 只有复核步骤能写入人工记录，模型的输出契约不包含该字段。
const category = documentClassificationResultSchema.shape.category;
export const reviewedClassificationSchema = documentClassificationResultSchema.extend({
  manualReview: z.object({
    originalCategory: category,
    changes: z.array(z.object({ from: category, to: category, at: z.string().datetime() })),
  }).optional(),
});
export type ReviewedClassification = z.infer<typeof reviewedClassificationSchema>;
