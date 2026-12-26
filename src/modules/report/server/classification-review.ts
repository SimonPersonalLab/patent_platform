import { z } from "zod";
import type { ReportWorkflowContext } from "../contracts";
import {
  applyTargetCategoryEdits, changeCategory, evidenceFeatures, manualScopesSchema,
  needsSchemeConfirmation, targetCategoryEditsSchema, withManualScopes,
} from "../domain/manual-target-categories";

// 兼容旧客户端提交的整表，只采纳文献 ID 和类型。证据和修改历史从任务快照读取。
const reviewSchema = z.object({
  classifications: z.array(z.object({
    patent: z.object({ id: z.string().min(1) }),
    classification: z.object({ category: targetCategoryEditsSchema.element.shape.category }),
  })).default([]),
  targetCategoryEdits: targetCategoryEditsSchema.default([]),
  manualScopes: manualScopesSchema.default([]),
});

export class ReviewInputError extends Error {}

export function parseClassificationReview(state: ReportWorkflowContext, input: unknown) {
  const data = reviewSchema.parse(input ?? {});
  const current = state.agentTargetClassifications;
  const documents = new Set(state.classifications?.map(row => row.patent.id));
  const remaining = new Set(documents);
  for (const row of data.classifications) {
    if (!remaining.delete(row.patent.id)) throw new ReviewInputError("复核文献与本次比对不一致，请刷新后重试");
  }
  const targets = new Map(current?.outputs.map(output => [output.targetId, new Set(output.results.map(row => row.documentId))]));
  if (data.manualScopes.length) {
    if (!documents.size || !(needsSchemeConfirmation(state) || current?.outputs.some(output => output.manualScope)))
      throw new ReviewInputError("当前比对没有可人工确认的方案");
    const labels = new Set(current?.outputs.map(output => output.label.trim()));
    const features = new Set(evidenceFeatures(state));
    const parts = new Set((current?.pendingParts ?? state.classificationV2?.pendingParts)?.map(part => part.id));
    for (const scope of data.manualScopes) {
      if (targets.has(scope.targetId) || labels.has(scope.label)) throw new ReviewInputError("评价方案重复，请检查方案名称");
      if (new Set(scope.features).size !== scope.features.length || scope.features.some(text => !features.has(text)) ||
        scope.partIds.some(id => !parts.delete(id)))
        throw new ReviewInputError("方案特征或待核对项已变化，请重新确认");
      targets.set(scope.targetId, new Set(documents));
      labels.add(scope.label);
    }
  }
  for (const edit of data.targetCategoryEdits) {
    if (!documents.has(edit.documentId) || !targets.get(edit.targetId)?.delete(edit.documentId))
      throw new ReviewInputError("请先确认对应的评价方案，并检查文献是否重复");
  }
  return data;
}

export function usesScopedReview(state: ReportWorkflowContext) {
  return needsSchemeConfirmation(state) || !!state.agentTargetClassifications?.outputs.some(output => output.results.length);
}

export function applyClassificationReview(state: ReportWorkflowContext, input: unknown) {
  const data = parseClassificationReview(state, input);
  const at = new Date().toISOString();
  const targets = withManualScopes(state, data.manualScopes, at);
  let changed = data.manualScopes.length > 0;
  const edits = data.targetCategoryEdits.filter(edit => targets?.outputs.find(output => output.targetId === edit.targetId)
    ?.results.find(row => row.documentId === edit.documentId)?.classification.category !== edit.category);
  const agentTargetClassifications = applyTargetCategoryEdits(targets, edits, at);
  changed ||= edits.length > 0;
  let classifications = state.classifications;
  if (!usesScopedReview(state) && data.classifications.length) {
    const categories = new Map(data.classifications.map(row => [row.patent.id, row.classification.category]));
    classifications = classifications?.map(row => {
      const category = categories.get(row.patent.id);
      if (!category || category === row.classification.category) return row;
      changed = true;
      return { ...row, classification: changeCategory(row.classification, category, at) };
    });
  }
  return {
    ...state, returnTo: undefined, classifications, agentTargetClassifications,
    // 保留旧版逐项证据和用户填写的评估事实，仅清除依赖本次分类的计算结果。
    ...(changed ? { authorizationBasis: undefined, evaluation: undefined, conclusion: undefined, reportDate: undefined } : {}),
  };
}
