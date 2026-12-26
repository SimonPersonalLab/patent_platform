import type { ReportWorkflowContext } from "../contracts";
import { filterScreenedCandidates } from "../../patent-search/server/services/retrieval-plan/service";
import { CLASSIFICATION_RULE_VERSION } from "../domain/classification-policy";

/** 仅在历史任务缺少选择快照时恢复原来的自动选择范围。 */
export function selectAutomaticPatentIds(
  items: Array<{ id: string }>,
  screening: Array<{ id: string; proceed: boolean }>,
) {
  return [...new Set(filterScreenedCandidates(items, screening).map((item) => item.id))].slice(0, 10);
}

/** 补充文献后重新分类，保留检索结果并清除依赖旧分类的下游结果。 */
export function prepareReferenceReanalysis(
  state: ReportWorkflowContext,
  uploadedReferences: NonNullable<ReportWorkflowContext["uploadedReferences"]>,
): ReportWorkflowContext {
  const { classifications, classificationV2, agentTargetClassifications, claimParseIssues, evaluationInput, authorizationBasis, reportDate, evaluation, conclusion, ...rest } = state;
  const previous = classifications || state.previousClassifications || [];
  const candidates = [...new Map([
    ...(state.searchResult?.items || []),
    ...previous.filter((item) => item.patent.source !== "uploaded" && item.patent.kind !== "UPLOADED" &&
      !state.additionalPatents?.some(patent => patent.id === item.patent.id))
      .map((item) => item.patent),
  ].map((patent) => [patent.id, patent])).values()];
  const screening = [...(state.candidateScreening || [])];
  for (const item of previous) {
    if (candidates.some((patent) => patent.id === item.patent.id) && !screening.some((entry) => entry.id === item.patent.id))
      screening.push({ id: item.patent.id, proceed: true, reason: "保留已有比对文献", matchedFeatureIds: [] });
  }
  return {
    ...rest,
    status: "active",
    returnTo: "classification-review",
    previousClassifications: previous,
    excludedSearchPatents: [],
    excludedUploadedReferences: [],
    ...(state.searchResult ? { searchResult: { ...state.searchResult, items: candidates } } : {}),
    candidateScreening: screening,
    selectedPatentIds: state.selectedPatentIds ?? selectAutomaticPatentIds(candidates, screening),
    uploadedReferences,
  };
}

/** 补充分析不能抹掉既有结论；删除文献后，其关联的旧组合结论须重新判断。 */
export function mergeReferenceClassifications(
  previous: NonNullable<ReportWorkflowContext["classifications"]>,
  fresh: NonNullable<ReportWorkflowContext["classifications"]>,
  availableIds: string[],
) {
  const available = new Set(availableIds);
  const retained = new Map(previous.filter((item) =>
    available.has(item.patent.id) && (item.classification.category !== "EXCLUDE" || item.classification.manualReview) &&
    (item.classification.metrics?.combinationDocumentIds || []).every((id) => available.has(id)),
  ).map((item) => [item.patent.id, item]));
  const updated = new Map(fresh.map((item) => [item.patent.id, item]));
  return availableIds.flatMap((id) => {
    const old = retained.get(id);
    const next = updated.get(id);
    if (old?.classification.manualReview && old.classification.category !== "REVIEW_REQUIRED" &&
      (!next || next.patent.pubDate === old.patent.pubDate)) return [old];
    // 新文献可能形成有效 Y 组合；未确认或排除判断不覆盖已有结果。
    const oldVerifiedForNewRules = old?.classification.ruleValidation?.version === CLASSIFICATION_RULE_VERSION && old.classification.ruleValidation.status === "PASS";
    // 任一旧待复核文献经重新核对得到有效排除结论后，不继续保留旧的待复核记录。
    const confirmedExclusion = old?.classification.category === "REVIEW_REQUIRED" && next?.classification.category === "EXCLUDE" &&
      next.classification.ruleValidation?.version === CLASSIFICATION_RULE_VERSION && next.classification.ruleValidation.status === "PASS" &&
      next.classification.decisionAudit?.verifiedByThreeAgents === true;
    const result = old && ((["X", "Y"].includes(old.classification.category) && (!next?.classification.ruleValidation || oldVerifiedForNewRules)) ||
      !next || (next.classification.category === "EXCLUDE" && !confirmedExclusion)) ? old : next;
    return result && result.classification.category !== "EXCLUDE" ? [result] : [];
  });
}
