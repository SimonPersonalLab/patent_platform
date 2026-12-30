import { isClassificationVisible } from "./classification-visibility";
import { z } from "zod";
import type { ReportWorkflowContext } from "../contracts";
import type { DocumentClassificationResult } from "../contracts/classification";

export const authorizationPointMappingSchema = z.array(z.object({
  name: z.string().trim().min(1).max(200),
  featureIds: z.array(z.string()).min(1),
  relatedDocumentIds: z.array(z.string()).max(30),
  commonKnowledgeEvidence: z.array(z.object({ documentId: z.string(), quote: z.string().trim().min(1).max(1000) })).max(5).default([]),
})).min(1).max(20);

export const authorizationBasisSchema = z.array(z.object({
  name: z.string(),
  hasXDocument: z.boolean(),
  yDocumentCount: z.number().int().min(0),
  yCombinationObvious: z.boolean(),
  isCommonKnowledgeOrObvious: z.boolean(),
  relatedADocumentCount: z.number().int().min(0),
  requiresHumanReview: z.boolean(),
})).min(1);
export type AuthorizationBasis = z.infer<typeof authorizationBasisSchema>;

type BasisDocument = { documentId: string; classification: DocumentClassificationResult };

function selectedYDocuments(documents: BasisDocument[]) {
  return new Set(documents.filter(item => item.classification.category === "Y").map(item => item.documentId));
}

function summarizeDocumentTypes(documents: BasisDocument[], yIds = selectedYDocuments(documents)) {
  const yDocuments = documents.filter(item => item.classification.category === "Y");
  const combinations = yDocuments.flatMap(({ documentId, classification }) => {
    const members = new Set(classification.metrics?.combinationDocumentIds);
    return classification.metrics?.motivationScore === "High" && members.size >= 2 &&
      members.has(documentId) && [...members].every(id => yIds.has(id)) ? [members.size] : [];
  });
  return {
    hasXDocument: documents.some(item => item.classification.category === "X"),
    yDocumentCount: combinations.length ? Math.min(...combinations) : yDocuments.length ? 1 : 0,
    yCombinationObvious: combinations.length > 0,
    relatedADocumentCount: documents.filter(item => item.classification.category === "A").length,
    requiresHumanReview: documents.some(item => item.classification.category === "REVIEW_REQUIRED"),
  };
}

/** 逐方案表格保存的类别直接进入该方案的评估。 */
export function buildScopedAuthorizationBasis(
  state?: Pick<ReportWorkflowContext, "agentTargetClassifications" | "classifications"> | null,
): AuthorizationBasis | undefined {
  const scoped = state?.agentTargetClassifications;
  if (!scoped || (!scoped.evidenceOnly && !scoped.pendingParts.length && !scoped.outputs.some(output => output.results.length))) return;

  const known = new Set(state.classifications?.map(item => item.patent.id));
  const points = scoped.outputs.flatMap(output => {
    if (output.partial) return [];
    const documents = [...new Map(output.results.filter(item => known.has(item.documentId) && isClassificationVisible(item.classification))
      .map(item => [item.documentId, item])).values()];
    return documents.length ? [{
      name: output.label,
      ...summarizeDocumentTypes(documents),
      isCommonKnowledgeOrObvious: false,
    }] : [];
  });
  if (!points.length || scoped.evidenceOnly || scoped.pendingParts.length ||
    scoped.outputs.some(output => output.partial || !output.results.some(item => known.has(item.documentId) && isClassificationVisible(item.classification)))) {
    points.push({
      name: "尚未完成评价的方案",
      ...summarizeDocumentTypes([]),
      isCommonKnowledgeOrObvious: false,
      requiresHumanReview: true,
    });
  }
  return points;
}

/** 特征不等同于独立发明点；按明确分组统计，文献和组合一律以已有分类记录为准。 */
export function buildAuthorizationBasis(
  state: Pick<ReportWorkflowContext, "classifications" | "retrievalPlan" | "disclosure" | "agentTargetClassifications">,
  mapping?: z.infer<typeof authorizationPointMappingSchema>,
  extractionFailed = false,
): AuthorizationBasis {
  const scoped = buildScopedAuthorizationBasis(state);
  if (scoped) return scoped;
  const documents = [...new Map((state.classifications || []).filter(item => isClassificationVisible(item.classification)).map(({ patent, classification }) =>
    [patent.id, { documentId: patent.id, classification }])).values()];
  const known = new Set(documents.map(item => item.documentId));
  const yIds = selectedYDocuments(documents);
  const hasXDocument = documents.some(item => item.classification.category === "X");
  const features = state.retrievalPlan?.features || [];
  if (mapping) {
    const covered = new Set(mapping.flatMap((point) => point.featureIds));
    if (mapping.some((point) => point.featureIds.some((id) => !features.some((feature) => feature.id === id)) ||
      point.relatedDocumentIds.some((id) => !known.has(id))) || features.some((feature) => !covered.has(feature.id)))
      throw new Error("发明点对应的特征或文献无效，不能自动计算授权前景");
  }
  const points = mapping || [{ name: state.disclosure.inventionName || "整体技术方案", featureIds: features.map((item) => item.id), relatedDocumentIds: [...known], commonKnowledgeEvidence: [] }];
  return points.map((point) => {
    const relevant = documents.filter(item => point.relatedDocumentIds.includes(item.documentId));
    const summary = summarizeDocumentTypes(relevant, yIds);
    const common = point.commonKnowledgeEvidence.some((evidence) => {
      const source = documents.find(item => item.documentId === evidence.documentId)?.classification;
      return source && point.relatedDocumentIds.includes(evidence.documentId) && source.decisionAudit?.verifiedByThreeAgents && /公知常识|容易想到|惯用手段|无创造性/.test(evidence.quote) &&
        !/不属于|并非|不构成|不能认定|无法认定|未认定|未证明|不能证明|非公知|不容易想到/.test(evidence.quote) &&
        source.conclusion.includes(evidence.quote);
    });
    return {
      name: point.name,
      ...summary,
      // X 已定义为整体方案全部必要特征被公开，不能被分组遗漏而变成高前景。
      hasXDocument,
      isCommonKnowledgeOrObvious: Boolean(common),
      requiresHumanReview: extractionFailed || summary.requiresHumanReview,
    };
  });
}
