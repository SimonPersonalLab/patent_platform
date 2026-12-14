import { z } from "zod";
import { evaluateProposal } from "./proposal-grade-evaluation";
import type { AuthorizationBasis } from "./authorization-basis";
import type { EnforceabilityAssessment } from "./enforceability-policy";

export const reportEvaluationFactsSchema = z.object({
  proposalName: z.string().trim().min(1).max(300),
  isUsedOnProduct: z.boolean(),
  isStandardEssentialPatent: z.boolean(),
  manualEnforceability: z.enum(["高", "低", "无"]).optional(),
  manualEnforceabilitySourceHash: z.string().min(1).optional(),
});
export type ReportEvaluationFacts = z.infer<typeof reportEvaluationFactsSchema>;

/** 草稿允许未选项目和空名称，不能冒充用户已确认事实。 */
export const reportEvaluationDraftSchema = z.object({
  proposalName: z.string().max(300),
  isUsedOnProduct: z.boolean().nullable(),
  isStandardEssentialPatent: z.boolean().nullable(),
  manualEnforceability: z.enum(["高", "低", "无"]).optional(),
  manualEnforceabilitySourceHash: z.string().min(1).optional(),
});
export type ReportEvaluationDraftData = z.infer<typeof reportEvaluationDraftSchema>;

export function restoreReportEvaluationDraft(state: { evaluationDraft?: ReportEvaluationDraftData; evaluationConfirmation?: ReportEvaluationConfirmation; disclosure?: { inventionName?: string } } | null | undefined, pending: { evaluationDraft?: ReportEvaluationDraftData; evaluationConfirmation?: ReportEvaluationConfirmation; proposalName?: string } = {}): ReportEvaluationDraftData {
  const saved = pending.evaluationDraft ?? state?.evaluationDraft;
  if (saved) return reportEvaluationDraftSchema.parse(saved);
  const confirmed = pending.evaluationConfirmation ?? state?.evaluationConfirmation;
  return { proposalName: confirmed?.proposalName ?? pending.proposalName ?? state?.disclosure?.inventionName ?? "", isUsedOnProduct: confirmed?.isUsedOnProduct ?? null, isStandardEssentialPatent: confirmed?.isStandardEssentialPatent ?? null, ...(confirmed?.manualEnforceability ? { manualEnforceability: confirmed.manualEnforceability, manualEnforceabilitySourceHash: confirmed.manualEnforceabilitySourceHash } : {}) };
}

export const reportEvaluationConfirmationSchema = z.object({
  proposalName: z.string().trim().min(1).max(300),
  standardAdaptation: z.boolean().optional(),
  vehicleApplication: z.boolean().optional(),
  usageProspect: z.enum(["高", "低", "无"]).optional(),
  authorizationProspect: z.enum(["高", "中", "低", "无"]).optional(),
  proposalGrade: z.enum(["A", "B", "C", "不通过"]).optional(),
  isUsedOnProduct: z.boolean().optional(),
  enforceability: z.enum(["高", "低", "无"]).optional(),
  manualEnforceability: z.enum(["高", "低", "无"]).optional(),
  manualEnforceabilitySourceHash: z.string().min(1).optional(),
  isStandardEssentialPatent: z.boolean().optional(),
}).superRefine((value, ctx) => {
  const facts = reportEvaluationFactsSchema.safeParse(value);
  const legacy = value.standardAdaptation !== undefined && value.vehicleApplication !== undefined &&
    value.usageProspect && value.authorizationProspect && value.proposalGrade;
  if (!facts.success && !legacy) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "请确认车型应用及标准适配专利信息" });
});

export type ReportEvaluationConfirmation = z.infer<
  typeof reportEvaluationConfirmationSchema
>;

/** 系统结论优先；人工选择仅适用于同一份待复核材料。 */
export function resolveReportEnforceability(confirmed: ReportEvaluationConfirmation, assessment?: EnforceabilityAssessment) {
  if (!assessment) return confirmed.enforceability;
  if (assessment.status === "ASSESSED" && assessment.value !== "待复核") return assessment.value;
  if (assessment.status === "REVIEW_REQUIRED" && confirmed.manualEnforceabilitySourceHash === assessment.sourceHash)
    return confirmed.manualEnforceability;
  return undefined;
}

/** 兼容旧报告的人工评级；新流程只接受事实，由服务端规则计算结果。 */
export function buildConfirmedReportEvaluation(
  input: ReportEvaluationConfirmation,
  basis?: AuthorizationBasis,
  assessment?: EnforceabilityAssessment,
) {
  const confirmed = reportEvaluationConfirmationSchema.parse(input);
  const facts = reportEvaluationFactsSchema.safeParse(confirmed);
  if (facts.success) {
    if (!basis?.length) throw new Error("缺少授权前景分析依据");
    const enforceability = resolveReportEnforceability(confirmed, assessment);
    const result = evaluateProposal({
      ...facts.data, enforceability: enforceability || "低", isUsedOnMarketProduct: false, relatedADocumentCount: 0, inventionPoints: basis,
    });
    if (!enforceability) return { ...result,
      usageProspect: facts.data.isStandardEssentialPatent ? "高" : "待复核",
      proposalGrade: result.authorizationProspect === "无" ? "不通过" : "待复核",
      applicationType: result.authorizationProspect === "无" ? "不申请专利" : "待复核",
      manualReviewRequired: true,
      ruleTrace: ["维权性：系统尚未确认，相关评级待复核。", ...result.ruleTrace.filter(line => !line.startsWith("用途前景：") && !line.startsWith("提案等级："))],
    };
    const reason = assessment?.status === "REVIEW_REQUIRED" ? `用户选择；系统待复核原因：${assessment.reason}` : assessment?.reason || "历史记录";
    return { ...result, ruleTrace: [`维权性：${enforceability}；${reason}`, ...result.ruleTrace] };
  }
  return {
    usageProspect: confirmed.usageProspect!,
    authorizationProspect: confirmed.authorizationProspect!,
    proposalGrade: confirmed.proposalGrade!,
    applicationType: "未指定",
    inventionPointAssessments: [],
    ruleTrace: [
      `用户确认用途前景：${confirmed.usageProspect}。`,
      `用户确认授权前景：${confirmed.authorizationProspect}。`,
      `用户确认提案等级：${confirmed.proposalGrade}。`,
    ],
    manualReviewRequired: false,
  };
}
