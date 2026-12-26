import { explorationSnapshotSchema, passageSchema } from "../patent-search/contracts/exploration";
import { z } from "zod";
import { parsedDisclosureSchema } from "@/modules/disclosure/contracts/parsed";
import { reviewedClassificationSchema } from "@/modules/report/contracts/classification";
import { manualScopeSchema } from "./domain/manual-target-categories";
import { classificationDecisionV2Schema, classificationEvidenceSchema } from "@/modules/report/contracts/classification-v2";
import {
  candidateScreeningSchema,
  retrievalPlanSchema,
  retrievalRoundSchema,
} from "@/modules/patent-search/contracts/retrieval";
import { proposalEvaluationInputSchema } from "@/modules/report/domain/proposal-grade-evaluation";
import { reportEvaluationConfirmationSchema, reportEvaluationDraftSchema } from "@/modules/report/domain/evaluation-confirmation";
import { authorizationBasisSchema } from "@/modules/report/domain/authorization-basis";
import { enforceabilityAssessmentSchema } from "./domain/enforceability-policy";
import { patentSearchStrategySchema, searchStrategyFieldsSchema } from "../patent-search/contracts/agent";
import { preliminaryClassificationSchema } from "./contracts/preliminary-classification";

export const reportPatentSchema = z.object({
  passage: passageSchema.optional(),
  id: z.string(),
  docNumber: z.string(),
  country: z.string().optional(),
  kind: z.string(),
  title: z.string(),
  abstract: z.string(),
  pubDate: z.string(),
  applicant: z.string(),
  ipcCodes: z.array(z.string()),
  semanticRank: z.number().int().positive().optional(),
  matchedSnippets: z.record(z.string(), z.array(z.string())).optional(),
  appDate: z.string().optional(),
  retrievalRouteIds: z.array(z.string()).optional(),
  retrievalMatchedFeatureIds: z.array(z.string()).optional(),
  retrievalMatchedFeatureCount: z.number().int().nonnegative().optional(),
  retrievalFeatureTotal: z.number().int().nonnegative().optional(),
  preliminaryCategory: z.enum(["X", "Y", "A", "UNDETERMINED"]).optional(),
  relevanceScore: z.number().nonnegative().optional(),
  matchedFeatureCount: z.number().int().nonnegative().optional(),
  partialFeatureCount: z.number().int().nonnegative().optional(),
  evaluatedFeatureCount: z.number().int().nonnegative().optional(),
  featureMatchStatus: z.enum(["completed", "insufficient", "pending"]).optional(),
  source: z.enum(["database", "uploaded"]).optional(),
});

export const reportPatentSearchResultSchema = z.object({
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  items: z.array(reportPatentSchema),
  exploration: explorationSnapshotSchema.optional(),
});

export const classifiedReportPatentSchema = z.object({
  patent: reportPatentSchema,
  classification: reviewedClassificationSchema,
});

export const proposalEvaluationResultSchema = z.object({
  usageProspect: z.string(),
  authorizationProspect: z.string(),
  proposalGrade: z.string(),
  applicationType: z.string(),
  inventionPointAssessments: z.array(
    z.object({
      name: z.string(),
      prospect: z.string(),
      reason: z.string(),
    }),
  ),
  ruleTrace: z.array(z.string()),
  manualReviewRequired: z.boolean(),
});

export const reportWorkflowContextSchema = z.object({
  reportId: z.string().uuid(),
  status: z.enum(["active", "cancelled", "completed"]).default("active"),
  disclosure: parsedDisclosureSchema,
  /** 用户提供的正式权利要求；未提供时仅能生成待复核的技术方案比对。 */
  targetClaimsText: z.string().trim().max(80_000).optional(),
  classificationReferenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // 报告在特征确认阶段允许尚未生成检索条件；执行检索前仍由 searchStrategySchema 校验。
  strategy: searchStrategyFieldsSchema.optional(),
  manualSearch: patentSearchStrategySchema.optional(),
  // 关键词入口保留检索式编辑状态，独立于交底书提取的特征计划。
  keywordPlan: retrievalPlanSchema.optional(),
  directReport: z.boolean().optional(),
  additionalPatents: z.array(reportPatentSchema).optional(),
  ipcDescriptions: z.record(z.string()).optional(),
  generatedFormula: z.string().optional(),
  retrievalPlan: retrievalPlanSchema.optional(),
  // 每条一级特征可产生语义、全文两条记录，完整保存实际执行的检索状态。
  retrievalRounds: z.array(retrievalRoundSchema).optional(),
  retrievalWarnings: z.array(z.string().max(1000)).max(20).optional(),
  retrievalCandidateCount: z.number().int().nonnegative().optional(),
  searchResult: reportPatentSearchResultSchema.optional(),
  candidateScreening: z.array(candidateScreeningSchema).max(50).optional(),
  preliminaryClassification: preliminaryClassificationSchema.optional(),
  selectedPatentIds: z.array(z.string()).optional(),
  uploadedReferences: z
    .array(
      z.object({
        id: z.string().uuid(),
        source: z.literal("uploaded"),
        fileName: z.string().min(1).max(300),
        docNumber: z.string().min(1).max(300),
        title: z.string().min(1).max(500),
        pubDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional(),
        descriptionSectionRecognized: z.boolean().optional(),
        abstract: z.string().max(20_000),
        claims: z.string().max(80_000),
        description: z.string().max(120_000),
        drawings: z.string().max(40_000),
        availableSections: z.array(z.enum(["claims", "description", "drawings"])),
      }),
    )
    .max(10)
    .optional(),
  classifications: z.array(classifiedReportPatentSchema).optional(),
  agentTargetClassifications: z.object({
    method: z.literal("ABC"),
    evidenceOnly: z.literal(true).optional(),
    pendingParts: z.array(z.object({ id: z.string(), featureIds: z.array(z.string()), reason: z.string() })),
    outputs: z.array(z.object({ targetId: z.string(), label: z.string(), partial: z.boolean(),
      manualScope: manualScopeSchema.extend({ confirmedAt: z.string().datetime().optional() }).optional(),
      results: z.array(z.object({ documentId: z.string(), classification: reviewedClassificationSchema })) })),
  }).optional(),
  classificationV2: z.object({
    reusedFeatureCount: z.number().int().nonnegative().optional(),
    branchScopes: z.array(z.object({ targetId: z.string(), label: z.string(), featureIds: z.array(z.string()), partial: z.boolean() })).optional(),
    pendingParts: z.array(z.object({ id: z.string(), featureIds: z.array(z.string()), reason: z.string() })).optional(),
    outputs: z.array(z.object({ targetId: z.string(), decisions: z.array(classificationDecisionV2Schema), disclosureMatrix: z.array(z.object({ documentId: z.string(), id: z.string(), status: z.string(), evidenceIds: z.array(z.string()) })).default([]), sourceWarnings: z.array(z.string()).default([]), evaluatedPairs: z.array(z.string()), truncated: z.boolean() })),
    evidence: z.array(classificationEvidenceSchema),
  }).optional(),
  claimParseIssues: z.array(z.string()).optional(),
  previousClassifications: z.array(classifiedReportPatentSchema).optional(),
  excludedSearchPatents: z.array(z.object({ id: z.string(), title: z.string(), reason: z.string() })).optional(),
  excludedUploadedReferences: z.array(z.object({ id: z.string(), title: z.string(), reason: z.string() })).optional(),
  evaluationInput: proposalEvaluationInputSchema.optional(),
  authorizationBasis: authorizationBasisSchema.optional(),
  enforceabilityAssessment: enforceabilityAssessmentSchema.optional(),
  evaluationConfirmation: reportEvaluationConfirmationSchema.optional(),
  evaluationDraft: reportEvaluationDraftSchema.optional(),
  reportDate: z.string().optional(),
  evaluation: proposalEvaluationResultSchema.optional(),
  conclusion: z.string().max(20_000).optional(),
  returnTo: z
    .enum([
      "strategy",
      "document-selection",
      "classification-review",
      "evaluation-input",
      "final-report",
    ])
    .optional(),
});

export type ReportWorkflowContext = z.infer<typeof reportWorkflowContextSchema>;

export const reportApprovalSchema = z.object({
  decision: z.enum(["approve", "cancel"]),
  data: z.unknown().optional(),
});

export const reportSuspendPayloadSchema = z.object({
  reportId: z.string().uuid(),
  kind: z.enum([
    "strategy",
    "document-selection",
    "classification-review",
    "evaluation-input",
    "final-report",
  ]),
  title: z.string(),
  data: z.unknown(),
});

export type ReportSuspendPayload = z.infer<typeof reportSuspendPayloadSchema>;
