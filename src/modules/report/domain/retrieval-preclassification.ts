import type { ReportWorkflowContext } from "../contracts";
import type { PreliminaryClassification } from "../contracts/preliminary-classification";
import { queryFeatures } from "./feature-query-scope";

type Patent = NonNullable<ReportWorkflowContext["searchResult"]>["items"][number];

/** 主排序始终为不同一级特征命中数；RRF只打破同数量的并列。 */
export function preclassifyRetrievalCandidates(state: ReportWorkflowContext, candidates: Patent[], limit = 50) {
  const plan = state.retrievalPlan!;
  const featureIds = [...new Set(queryFeatures(plan).map(f => f.id))];
  const allowed = new Set(featureIds);
  const routeToFeature = new Map(plan.routes.filter(r => r.featureId && allowed.has(r.featureId)).map(r => [r.id, r.featureId!]));
  const hitSets = new Map<string, Set<string>>();
  const channelSets = new Map<string, { keyword: Set<string>; semantic: Set<string> }>();
  const ranked = candidates.map((patent, index) => {
    const hits = new Set<string>(), keyword = new Set<string>(), semantic = new Set<string>();
    for (const route of patent.retrievalRouteIds || []) {
      const split = route.lastIndexOf(":");
      const channel = split < 0 ? "" : route.slice(split + 1);
      // 旧OR说明书独立召回不冒充新规则的AND特征命中。
      if (!["keyword", "semantic"].includes(channel)) continue;
      const featureId = routeToFeature.get(route.slice(0, split));
      if (!featureId) continue;
      hits.add(featureId);
      (channel === "keyword" ? keyword : semantic).add(featureId);
    }
    hitSets.set(patent.id, hits); channelSets.set(patent.id, { keyword, semantic });
    return { ...patent, retrievalMatchedFeatureCount: hits.size, retrievalMatchedFeatureIds: featureIds.filter(id => hits.has(id)), retrievalFeatureTotal: featureIds.length, originalOrder: index };
  }).sort((a, b) => b.retrievalMatchedFeatureCount - a.retrievalMatchedFeatureCount || (b.relevanceScore || 0) - (a.relevanceScore || 0) || a.originalOrder - b.originalOrder);
  const allCovered = (ids: string[]) => featureIds.length > 0 && featureIds.every(f => ids.some(id => hitSets.get(id)?.has(f)));
  const full = new Set(ranked.filter(p => featureIds.length > 0 && p.retrievalMatchedFeatureCount === featureIds.length).map(p => p.id));
  const closest = ranked.find(p => p.retrievalMatchedFeatureCount > 0)?.id;
  const signature = new Set<string>();
  const choices = ranked.filter(p => {
    const key = p.retrievalMatchedFeatureIds.join("|");
    if (!key || signature.has(key)) return false;
    signature.add(key); return true;
  }).map(p => p.id);
  let combination: string[] = [];
  if (!full.size && closest) {
    // 优先最接近文献的两篇组合，然后检查其他更小的两篇组合，再检查最接近文献的三篇组合。
    for (const other of choices) if (other !== closest && allCovered([closest, other])) { combination = [closest, other]; break; }
    if (!combination.length) outer: for (let i = 0; i < choices.length; i++) for (let j = i + 1; j < choices.length; j++) {
      if (allCovered([choices[i], choices[j]])) { combination = [choices[i], choices[j]]; break outer; }
    }
    if (!combination.length) outer: for (let i = 0; i < choices.length; i++) for (let j = i + 1; j < choices.length; j++) {
      if (choices[i] !== closest && choices[j] !== closest && allCovered([closest, choices[i], choices[j]])) { combination = [closest, choices[i], choices[j]]; break outer; }
    }
    if (!combination.length) {
      const chosen = [closest], covered = new Set(hitSets.get(closest));
      while (covered.size < featureIds.length) {
        const next = choices.filter(id => !chosen.includes(id)).map(id => ({ id, gain: [...hitSets.get(id)!].filter(f => !covered.has(f)).length }))
          .sort((a, b) => b.gain - a.gain)[0];
        if (!next?.gain) break;
        chosen.push(next.id); for (const f of hitSets.get(next.id)!) covered.add(f);
      }
      if (allCovered(chosen)) combination = chosen;
    }
    // 删除无独立贡献的冗余成员；不要求必须保留系统最初选中的文献。
    for (let i = combination.length - 1; i >= 0; i--) {
      const without = combination.filter((_, index) => index !== i);
      if (allCovered(without)) combination = without;
    }
  }
  const retrievalComplete = !!state.retrievalRounds && plan.routes.every(route => state.retrievalRounds!.some(round => round.routeId === `${route.id}:keyword` && round.status === "completed"));
  const union = new Set(ranked.flatMap(p => p.retrievalMatchedFeatureIds));
  const missingFeatureIds = featureIds.filter(f => !union.has(f));
  const mandatory = combination.length ? combination : [];
  // 截取候选前保证推荐组合成员不被截掉，避免保留锚点却丢失唯一补足文献。
  const selectedIds = new Set(ranked.slice(0, Math.max(0, limit - mandatory.length)).map(p => p.id));
  for (const id of mandatory.slice(0, limit)) selectedIds.add(id);
  for (const p of ranked) { if (selectedIds.size >= limit) break; selectedIds.add(p.id); }
  const selected = ranked.filter(p => selectedIds.has(p.id)).slice(0, limit);
  const proposals = selected.map(p => {
    const category = full.has(p.id) ? "X" as const : combination.includes(p.id) ? "Y" as const : !retrievalComplete || !p.retrievalMatchedFeatureCount ? "UNDETERMINED" as const : "A" as const;
    const reason = category === "X" ? "本轮检索命中全部一级特征，程序初判X，待全文核查公开内容及关系。" : category === "Y" ? "与推荐组合成员的检索命中特征并集覆盖全部一级特征，程序初判Y，待核查技术启示及关系。" : category === "A" ? "本轮范围内未命中全部特征且未纳入推荐覆盖组合，程序初判A，最终相关性与类别由全文分析确定。" : "检索存在未完成项或缺少可靠特征来源，暂不初判类型。";
    return { id: p.id, category, featureIds: p.retrievalMatchedFeatureIds, keywordFeatureIds: featureIds.filter(f => channelSets.get(p.id)!.keyword.has(f)), semanticFeatureIds: featureIds.filter(f => channelSets.get(p.id)!.semantic.has(f)), combinationDocumentIds: category === "Y" ? combination : [], missingFeatureIds: featureIds.filter(f => !hitSets.get(p.id)!.has(f)), reason };
  });
  const preliminary: PreliminaryClassification = { method: "retrieval-feature-count", featureIds, retrievalComplete, closestDocumentId: closest,
    combinations: combination.length ? [{ documentIds: combination, closestDocumentId: ranked.find(p => combination.includes(p.id))!.id, featureIds, requiresReview: combination.length > 3 || combination.length > limit }] : [], missingFeatureIds, documents: proposals };
  return { items: selected.map(({ originalOrder, ...p }) => ({ ...p, preliminaryCategory: proposals.find(d => d.id === p.id)!.category })), preliminary };
}

/** 保留检索阶段的候选集，勾选篇数上限只在提交分析时生效。 */
export function rankReportCandidatesByRetrieval(state: ReportWorkflowContext): ReportWorkflowContext {
  const { items, preliminary } = preclassifyRetrievalCandidates(state, state.searchResult?.items || [], 50);
  return { ...state, retrievalPlan: { ...state.retrievalPlan!, relevanceMethod: "retrieval-feature-count" }, preliminaryClassification: preliminary,
    candidateScreening: items.map(p => ({ id: p.id, proceed: true, reason: preliminary.documents.find(d => d.id === p.id)!.reason, matchedFeatureIds: [] })),
    searchResult: { ...state.searchResult!, limit: 50, items },
    retrievalWarnings: [...(state.retrievalWarnings || []), ...(preliminary.combinations.some(c => c.requiresReview) ? ["检索初筛的词项命中需要四篇或更多文献才能覆盖全部特征；这只是检索提示，不代表全文比对未完成。正式类别以逐篇原文证据和模型复核结果为准，超过三篇的组合仍需单独核对。"] : [])].slice(0, 20),
  };
}
