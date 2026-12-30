import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { activeKeywords, reportFeatureFormula, buildReportKeywordFormula, reportIpcCodes, reportKeywordGroups, reportSearchMode } from "./report-keyword-formula";

type Option = { id: string; label: string; formula: string };

/** 一句方案可能只提取出一个特征。允许按独立概念交叉，保留同义组和整式的 IPC 范围。 */
export function singleRouteCombinations(route: RetrievalPlan["routes"][number]) {
  if (route.formulaMode === "manual" || reportSearchMode(route) === "ipc") return;
  const groups = normalizeKeywordGroups(activeKeywords(route), reportKeywordGroups(route));
  if (groups.length < 3) return;
  const options = groups.map((group, index) => ({
    id: String(index),
    label: "词组 " + (index + 1),
    formula: buildReportKeywordFormula(group.keywords, [], [group], route.keywordScopes),
  }));
  function selection(ids: string[], connector: "AND" | "OR") {
    const keywordGroups = groups.filter((_, index) => ids.includes(String(index)));
    const keywords = keywordGroups.flatMap(group => group.keywords);
    return { ...route, keywords, groupConnector: connector,
      keywordGroups: connector === "OR" ? [{ keywords, operator: "OR" as const }] : keywordGroups };
  }
  function combine(ids: string[], connector: "AND" | "OR") {
    if (route.searchModes) return "(" + reportFeatureFormula(selection(ids, connector)) + ")";
    const included = groups.filter((_, index) => ids.includes(String(index)));
    const keywords = included.flatMap(group => group.keywords);
    const active = connector === "OR" ? [{ keywords, operator: "OR" as const }] : included;
    return "(" + buildReportKeywordFormula(keywords, reportIpcCodes(route), active, route.keywordScopes) + ")";
  }
  return { options, combine, selection };
}

/** 只生成可选的交叉检索，不改变逐特征召回、技术特征归属或报告评价对象。 */
export function suggestFeatureCombinations(plan: RetrievalPlan, options: Option[]) {
  const structure = plan.targetStructure;
  const rows = new Map(structure?.features.map(row => [row.id, row]));
  const optionsById = new Map(options.map(option => [option.id, option]));
  const features = new Map(plan.features.map(feature => [feature.id, feature]));
  const targets = plan.schemeReview?.targets?.length ? plan.schemeReview.targets : structure?.targets || [];
  const relations = [...(structure?.relations || []), ...(plan.schemeReview?.addedRelations || [])];
  const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort());
  const linked = new Set<string>(), excluded = new Set<string>();
  for (const relation of relations) {
    const key = pairKey(relation.fromId, relation.toId);
    if (relation.logic === "OR") excluded.add(key);
    else if ((relation.logic === "AND" || relation.logic === "SEQUENCE") &&
      relation.sourceStatus !== "UNLOCATED" && !relation.uncertainty) linked.add(key);
  }
  const items = plan.routes.flatMap((route, index) => {
    const id = route.featureId, option = optionsById.get(route.id);
    if (!id || !option?.formula || route.purpose === "TOPIC") return [];
    const row = rows.get(id), feature = features.get(id);
    if (!feature || row?.hierarchyLevel === "L2" || (plan.queryScope === "L1" && row?.hierarchyLevel !== "L1")) return [];
    const core = feature.isInnovation || feature.importance === "CORE" || row?.type === "CORE" || row?.importanceCandidate === "CORE";
    const branches = targets.filter(target => target.featureIds.includes(id)).map(target => target.id);
    const schemes = (structure?.memberships || []).filter(item => item.featureId === id && item.role !== "UNDETERMINED")
      .map(item => item.schemeGroupId);
    const alternatives = (structure?.alternatives || []).filter(group => group.featureIds.includes(id)).map(group => group.id);
    return [{ id, index, option, core, branches, schemes, alternatives }];
  });
  type Item = typeof items[number];
  const candidates = new Map<string, { items: Item[]; links: number; core: number; span: number }>();
  function add(group: Item[]) {
    const ordered = [...group].sort((a, b) => a.index - b.index);
    if (new Set(group.map(item => item.option.formula)).size !== group.length) return;
    for (const field of ["branches", "schemes"] as const) {
      const assigned = group.filter(item => item[field].length);
      if (assigned.length > 1 && !assigned[0][field].some(id => assigned.every(item => item[field].includes(id)))) return;
    }
    let links = 0;
    for (const [i, a] of ordered.entries()) {
      for (const b of ordered.slice(i + 1)) {
        const key = pairKey(a.id, b.id);
        if (a.id === b.id || excluded.has(key) || a.alternatives.some(id => b.alternatives.includes(id))) return;
        if (linked.has(key)) links++;
      }
    }
    const key = JSON.stringify(ordered.map(item => item.index));
    candidates.set(key, {
      items: ordered, links, core: ordered.filter(item => item.core).length,
      span: ordered.at(-1)!.index - ordered[0].index,
    });
  }
  // 从原文顺序、核心特征和已识别的关联边生成候选，避免对长交底书穷举全部子集。
  const byId = new Map(items.map(item => [item.id, item]));
  const core = items.find(item => item.core);
  for (const [i, item] of items.entries()) {
    if (items[i + 1]) add([item, items[i + 1]]);
    if (items[i + 2]) {
      add([item, items[i + 2]]);
      add([item, items[i + 1], items[i + 2]]);
    }
    if (core && core !== item) add([core, item]);
  }
  const neighbors = new Map<Item, Set<Item>>();
  for (const relation of relations) {
    const a = byId.get(relation.fromId), b = byId.get(relation.toId);
    if (!a || !b || !linked.has(pairKey(a.id, b.id))) continue;
    add([a, b]);
    if (core && a !== core && b !== core) add([core, a, b]);
    for (const [from, to] of [[a, b], [b, a]]) {
      if (!neighbors.has(from)) neighbors.set(from, new Set());
      neighbors.get(from)!.add(to);
    }
  }
  for (const [center, adjacent] of neighbors) {
    const ordered = [...adjacent].sort((a, b) => a.index - b.index);
    for (let i = 1; i < ordered.length; i++) add([ordered[i - 1], center, ordered[i]]);
  }
  const ranked = [...candidates.values()].sort((a, b) =>
    b.links - a.links || b.core - a.core || a.span - b.span);
  const suggestions: { ids: string[]; label: string; reason: string }[] = [];
  for (const size of [2, 3]) {
    let count = 0;
    for (const candidate of ranked) {
      if (candidate.items.length !== size) continue;
      const choices = candidate.items.map(item => item.option);
      try {
        validateWorkbenchFormula(choices.map(choice => "(" + choice.formula + ")").join(" AND "));
      } catch { continue; }
      suggestions.push({
        ids: choices.map(choice => choice.id),
        label: choices.map(choice => choice.label).join(" AND "),
        reason: candidate.links ? "优先组合有关联的特征" : candidate.core ? "包含核心特征" : "按特征顺序组合",
      });
      if (++count === (size === 2 ? 3 : 2)) break;
    }
  }
  return suggestions;
}
