import { z } from "zod";

const id = z.string().trim().min(1);
const ids = z.array(id);

/** 分类依据均须指向本次输入中的目标、文献与已核验原文。 */
export const classificationEvidenceSchema = z.object({
  id, documentId: id, text: z.string().trim().min(1), locator: z.string().trim().min(1),
  kind: z.enum(["DOCUMENT", "COMMON_KNOWLEDGE"]).default("DOCUMENT"),
  verified: z.boolean(),
});

export const classificationInputV2Schema = z.object({
  targetId: id,
  targetVersion: z.number().int().positive(),
  documentIds: ids.min(1),
  featureIds: ids.default([]),
  /** 兼容历史输入，不再作为分类条件。 */
  dateStatusByDocument: z.record(z.enum(["PASS", "UNKNOWN", "SPECIAL_RECHECK", "NOT_APPLICABLE"])).default({}),
  evidence: z.array(classificationEvidenceSchema),
});

const base = {
  targetId: id, targetVersion: z.number().int().positive(), evidenceIds: ids,
  reason: z.string().trim().min(1), missingInformation: z.array(z.string()),
};

export const classificationDecisionV2Schema = z.discriminatedUnion("result", [
  z.object({ ...base, result: z.literal("X_NOVELTY_CANDIDATE"), documentId: id, sameSolution: z.boolean(), relationshipsPreserved: z.boolean() }),
  z.object({ ...base, result: z.literal("X_INVENTIVENESS_CANDIDATE"), documentId: id, commonKnowledgeEvidenceIds: ids.min(1), distinguishingFeatureIds: ids.min(1), actualTechnicalProblem: z.string().trim().min(1) }),
  z.object({ ...base, result: z.literal("Y_COMBINATION_CANDIDATE"), combinationId: id, documentIds: ids.min(2), closestDocumentId: id, motivation: z.string().trim().min(1), distinguishingFeatureIds: ids.min(1), actualTechnicalProblem: z.string().trim().min(1), obstacles: z.array(z.string()) }),
  z.object({ ...base, result: z.literal("A_CANDIDATE"), documentId: id, xEvaluated: z.boolean(), yEvaluated: z.boolean(), evaluatedScope: z.string().trim().min(1), unresolvedKeyIssues: z.array(z.string()) }),
  z.object({ ...base, result: z.literal("NOT_X"), documentId: id }),
  z.object({ ...base, result: z.literal("COMBINATION_NOT_SUPPORTED"), documentIds: ids.min(2) }),
  z.object({ ...base, result: z.literal("UNCERTAIN"), documentId: id.optional(), documentIds: ids.optional() }),
  z.object({ ...base, result: z.literal("SPECIAL_RECHECK"), documentId: id.optional(), documentIds: ids.optional() }),
  z.object({ ...base, result: z.literal("IRRELEVANT"), documentId: id }),
  z.object({ ...base, result: z.literal("X_RECHECK"), documentId: id }),
  z.object({ ...base, result: z.literal("Y_RECHECK"), documentId: id }),
]);

export type ClassificationInputV2 = z.infer<typeof classificationInputV2Schema>;
export type ClassificationDecisionV2 = z.infer<typeof classificationDecisionV2Schema>;
