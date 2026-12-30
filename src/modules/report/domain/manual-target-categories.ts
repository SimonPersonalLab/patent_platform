import { z } from "zod";
import type { ReportWorkflowContext } from "../contracts";
import { documentClassificationResultSchema, type ReviewedClassification } from "../contracts/classification";
import { legacyStructureReviewReason } from "./structure-classification-policy";

const category = documentClassificationResultSchema.shape.category;
export const targetCategoryEditsSchema = z.array(z.object({
  targetId: z.string().min(1), documentId: z.string().min(1), category,
})).max(1000);

export const manualScopeSchema = z.object({
  description: z.string().trim().max(2000),
  features: z.array(z.string().min(1)).max(200),
  partIds: z.array(z.string().min(1)).max(200),
});
export const manualScopesSchema = z.array(manualScopeSchema.extend({
  targetId: z.string().regex(/^manual:[a-zA-Z0-9-]{1,64}$/),
  label: z.string().trim().min(1).max(100),
}).refine(scope => !!scope.description || scope.features.length > 0)).max(16);
export type ManualScope = z.infer<typeof manualScopesSchema>[number];
type ReviewState = Pick<ReportWorkflowContext, "classifications" | "agentTargetClassifications" | "classificationV2">;

export function needsSchemeConfirmation(state: ReviewState) {
  const scoped = state.agentTargetClassifications;
  if (scoped) return !!(scoped.evidenceOnly || scoped.pendingParts.length);
  return !!(state.classificationV2?.branchScopes || state.classificationV2?.pendingParts?.length ||
    state.classifications?.some(({ classification }) => classification.riskFlags?.includes("SCHEME_SCOPE_UNRESOLVED")
      || classification.conclusion === legacyStructureReviewReason));
}

export function evidenceFeatures(state: ReviewState) {
  return [...new Set(state.classifications?.flatMap(row =>
    (row.classification.featureMappings ?? []).map(item => item.targetFeature).filter(text => text.trim())) ?? [])];
}

export function scopeText(scope: Pick<ManualScope, "features" | "description">) {
  return [...scope.features, scope.description].filter(Boolean).join("；");
}

/** 未确认部分留在原始证据表，已确认的方案彼此独立，不继承其他方案的类型。 */
export function withManualScopes(state: ReviewState, scopes: ManualScope[], confirmedAt?: string): ReviewState["agentTargetClassifications"] {
  const current = state.agentTargetClassifications;
  if (!scopes.length) return current;
  const resolved = new Set(scopes.flatMap(scope => scope.partIds));
  const pendingParts = (current?.pendingParts ?? state.classificationV2?.pendingParts ?? [])
    .filter(part => !resolved.has(part.id));
  const outputs = scopes.map(({ targetId, label, ...scope }) => {
    const selected = new Set(scope.features);
    return {
      targetId, label, partial: false, manualScope: { ...scope, confirmedAt },
      results: (state.classifications ?? []).map(({ patent, classification }) => ({
        documentId: patent.id,
        classification: {
          ...classification,
          category: "REVIEW_REQUIRED" as const, requiresHumanReview: true,
          manualReview: undefined, candidateCategory: undefined,
          // 汇总摘要和组合评分可能来自另一组特征，不能套用于新方案。
          comparisonSummary: undefined, metrics: undefined,
          featureMappings: (classification.featureMappings ?? []).filter(item => selected.has(item.targetFeature)),
        },
      })),
    };
  });
  return { method: "ABC", pendingParts, evidenceOnly: pendingParts.length ? true : undefined,
    outputs: [...(current?.outputs ?? []), ...outputs] };
}

export function changeCategory(original: ReviewedClassification, next: ReviewedClassification["category"], at?: string): ReviewedClassification {
  if (next === original.category) return original;
  const changes = original.manualReview?.changes ?? [];
  return {
    ...original, category: next, requiresHumanReview: next === "REVIEW_REQUIRED",
    manualReview: {
      originalCategory: original.manualReview?.originalCategory ?? original.category,
      changes: at ? [...changes, { from: original.category, to: next, at }] : changes,
    },
  };
}

export function applyTargetCategoryEdits(
  current: ReviewState["agentTargetClassifications"], edits: z.infer<typeof targetCategoryEditsSchema>, at?: string,
) {
  if (!current || !edits.length) return current;
  return { ...current, outputs: current.outputs.map(output => ({ ...output, results: output.results.map(result => {
    const edit = edits.find(item => item.targetId === output.targetId && item.documentId === result.documentId);
    return edit ? { ...result, classification: changeCategory(result.classification, edit.category, at) } : result;
  }) })) };
}

export function classificationReason(classification: ReviewedClassification) {
  if (!classification.manualReview) return classification.conclusion;
  return classification.category === "REVIEW_REQUIRED" ? "人工标记为待复核" : `人工确认文献类型为 ${classification.category} 类`;
}
