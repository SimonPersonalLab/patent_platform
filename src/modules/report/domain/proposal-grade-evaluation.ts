import { z } from "zod";

export const proposalEvaluationInputSchema = z.object({
  isUsedOnProduct: z.boolean(),
  isUsedOnMarketProduct: z.boolean().default(false),
  enforceability: z.enum(["高", "低", "无"]),
  isStandardEssentialPatent: z.boolean(),
  relatedADocumentCount: z.number().int().min(0),
  inventionPoints: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        hasXDocument: z.boolean(),
        yDocumentCount: z.number().int().min(0),
        yCombinationObvious: z.boolean(),
        isCommonKnowledgeOrObvious: z.boolean(),
        relatedADocumentCount: z.number().int().min(0).optional(),
        requiresHumanReview: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(20),
});

export type ProposalEvaluationInput = z.infer<
  typeof proposalEvaluationInputSchema
>;

type PointProspect = "高" | "中" | "低" | "无" | "待复核";

function evaluateInventionPoint(
  point: ProposalEvaluationInput["inventionPoints"][number],
  relatedADocumentCount: number,
) {
  if (point.isCommonKnowledgeOrObvious || point.hasXDocument) {
    return {
      name: point.name,
      prospect: "无" as PointProspect,
      reason: point.hasXDocument
        ? "存在 X 类文件，单篇对比文献可能已披露必要技术特征。"
        : "属于公知常识、容易想到、惯用手段简单组合或缺乏创造性的转用/替代。",
    };
  }
  if (point.requiresHumanReview) {
    return { name: point.name, prospect: "待复核" as PointProspect, reason: "发明点或相关文献尚有未确认事实，暂不能自动确定授权前景。" };
  }
  if (
    (point.yDocumentCount === 2 && point.yCombinationObvious) ||
    (point.yDocumentCount >= 3 && point.yCombinationObvious)
  ) {
    return {
      name: point.name,
      prospect: "低" as PointProspect,
      reason: `存在 ${point.yDocumentCount} 个 Y 类文件，且其组合被判断为容易想到。`,
    };
  }
  if (point.yDocumentCount > 0) {
    return { name: point.name, prospect: "待复核" as PointProspect, reason: "存在尚未确认的分类或无有效组合依据的 Y 类文献，暂不能自动确定授权前景。" };
  }
  if ((point.relatedADocumentCount ?? relatedADocumentCount) >= 5) {
    return {
      name: point.name,
      prospect: "中" as PointProspect,
      reason: "未发现影响创造性的 X/Y 类文件，相关 A 类文件达到 5 件，授权前景为中。",
    };
  }
  return {
    name: point.name,
    prospect: "高" as PointProspect,
    reason: "未发现影响创造性的 X/Y 类文件，且相关 A 类文件少于 5 件。",
  };
}

export function evaluateProposal(input: ProposalEvaluationInput) {
  const points = input.inventionPoints.map((point) =>
    evaluateInventionPoint(point, input.relatedADocumentCount),
  );
  const prospects = points.map((point) => point.prospect);
  const authorizationProspect = prospects.includes("高")
    ? "高"
    : prospects.includes("待复核")
      ? "待复核"
    : prospects.includes("中")
      ? "中"
      : prospects.includes("低")
        ? "低"
        : prospects.every((prospect) => prospect === "无")
          ? "无"
          : "待复核";

  const usageProspect = input.isStandardEssentialPatent
    ? "高"
    : input.enforceability === "无"
      ? "无"
      : input.isUsedOnProduct && input.enforceability === "高" ? "高" : "低";

  let proposalGrade: "A" | "B" | "C" | "不通过" | "待复核";
  let applicationType: "发明" | "实用新型" | "不申请专利" | "待复核";
  if (authorizationProspect === "无" || usageProspect === "无") {
    proposalGrade = "不通过";
    applicationType = "不申请专利";
  } else if (authorizationProspect === "高" && usageProspect === "高") {
    proposalGrade = "A";
    applicationType = "发明";
  } else if ((authorizationProspect === "高" && usageProspect === "低") ||
    (authorizationProspect === "中" && usageProspect === "高")) {
    proposalGrade = "B";
    applicationType = "发明";
  } else if (authorizationProspect === "中" && usageProspect === "低") {
    proposalGrade = "C";
    applicationType = "发明";
  } else if (authorizationProspect === "低") {
    proposalGrade = "C";
    applicationType = "实用新型";
  } else {
    proposalGrade = "待复核";
    applicationType = "待复核";
  }

  const ruleTrace = [
    input.isStandardEssentialPatent
      ? "用途前景：标准适配专利判定为高。"
      : input.enforceability === "无"
        ? "用途前景：无法维权且非标准适配专利，判定为无。"
        : `用途前景：${input.isUsedOnProduct ? "用于产品" : "未用于产品"}、维权性${input.enforceability}、非标准适配专利，判定为${usageProspect}。`,
    `授权前景：${points.map((point) => `${point.name}=${point.prospect}`).join("；")}。`,
    input.isUsedOnProduct
      ? "产品使用：已使用、计划使用于具体车型，或已明确应用于某一架构。"
      : "产品使用：尚未使用于产品。",
    `提案等级：${proposalGrade}；申请类型：${applicationType}。`,
  ];

  return {
    usageProspect,
    authorizationProspect,
    proposalGrade,
    applicationType,
    inventionPointAssessments: points,
    ruleTrace,
    manualReviewRequired:
      authorizationProspect === "待复核",
  };
}
