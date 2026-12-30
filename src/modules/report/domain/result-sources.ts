import { formulaCountKey, formulaEntries, formulaMethod, formulaTypes, type FormulaSet } from "@/modules/patent-search/domain/formula-set";
import type { ExplorationSnapshot } from "@/modules/patent-search/contracts/exploration";
import { featureExploration, retrievalUnits, sharedSearch, sourceUnits, positiveText } from "@/modules/patent-search/domain/search-units";
import { z } from "zod";
import type { FormulaLabels, SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { formatKeywordExpression } from "@/modules/patent-search/domain/keyword-expression";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { independentFormulaGroups } from "@/modules/patent-search/domain/formula-groups";
import type { ReportWorkflowContext } from "../contracts";
import { buildFeatureTree } from "./feature-tree";
import { featurePlanFormula, reportFormulaSet, preferredFeatureIpc, reportFeatureFormula, reportSearchMode } from "./report-keyword-formula";

export const methodLabels = {
  keywords: "关键词检索", ipc: "仅 IPC", keywords_ipc: "关键词 + IPC",
  semantic: "语义补充", formula: "布尔检索式", conditions: "其他条件",
};
export const resultFilterSchema = z.object({
  layer: z.enum(["main", "expanded", "all"]).optional(),
  routeId: z.string().min(1).max(512).optional(),
  featureId: z.string().min(1).max(512).optional(),
  formulaType: z.enum(formulaTypes).optional(),
  method: z.enum(["both", "keywords", "ipc", "keywords_ipc", "semantic", "formula", "conditions"]).optional(),
});
export type ResultFilter = z.infer<typeof resultFilterSchema>;
export type ResultSource = {
  id: string;
  /** 一条检索式可同时有文本和语义命中。 */
  formulaId?: string;
  formulaSet?: FormulaSet;
  preferredIpc?: string[];
  featureId?: string;
  label: string;
  title: string;
  formula: string;
  method: keyof typeof methodLabels;
  channelLabel?: "检索式命中" | "语义命中";
};

/** 同一篇可能命中多条路线。多个筛选条件必须由同一条路线满足。 */
export function filterResultSources(sources: ResultSource[], filter: ResultFilter) {
  const semantic = new Set(sources.filter(s => s.method === "semantic" && s.formulaId).map(s => s.formulaId));
  return sources.filter(source => (!filter.method || filter.method === source.method
    || (filter.method === "formula" && source.method !== "semantic")
    || (filter.method === "both" && source.method !== "semantic" && semantic.has(source.formulaId)))
    && (!filter.formulaType || filter.method === "semantic" || filter.formulaType === source.method)
    && (!filter.featureId || filter.featureId === source.featureId)
    && (!filter.routeId || filter.routeId === source.id || filter.routeId === source.formulaId));
}

export function matchesResultSources(sources: ResultSource[], ids: string[] = [], both = false) {
  const hits = new Set(ids);
  return sources.some(source => hits.has(source.id) && (!both || hits.has(source.formulaId + ":semantic")));
}

/** 统计整轮去重结果。旧记录只有在保存了全部命中来源时才能从列表补算。 */
export function resultSourceCounts(sources: ResultSource[], snapshot: ExplorationSnapshot | undefined,
  resultTotal: number, items: { retrievalRouteIds?: string[] }[]) {
  const total = snapshot?.layers ? snapshot.layers.main + snapshot.layers.expanded : resultTotal;
  const complete = total === items.length && items.every(item => item.retrievalRouteIds?.length);
  if (!snapshot && (!complete || !sources.some(source => source.formulaId))) return;
  function countItems(filter: ResultFilter) {
    const selected = filterResultSources(sources, filter);
    return items.filter(item => matchesResultSources(selected, item.retrievalRouteIds, filter.method === "both")).length;
  }
  const summary = {
    total,
    keyword: snapshot?.keyword ?? countItems({ method: "formula" }),
    semantic: snapshot?.semantic ?? countItems({ method: "semantic" }),
    both: snapshot?.both ?? countItems({ method: "both" }),
  };
  function count(filter: ResultFilter): number | undefined {
    const { routeId = "", method, formulaType } = filter;
    const single = !routeId || sources.every(s => (s.formulaId ?? s.id) === routeId);
    const scope = single ? summary : snapshot?.counts?.[routeId];
    if (formulaType) {
      const both = method === "both";
      const key = formulaCountKey(formulaType, single ? "" : routeId, both);
      const stored = snapshot?.formulaCounts?.[key];
      if (stored !== undefined) return stored;
      const matching = filterResultSources(sources, { routeId, method: both ? "both" : "formula" });
      const available = both ? scope?.both : scope?.keyword;
      if (available === 0 || (available !== undefined && matching.every(s => s.method === formulaType))) return available;
    } else if (scope) {
      if (method === "formula") return scope.keyword;
      if (method === "semantic") return scope.semantic;
      if (method === "both") return scope.both;
      return single ? total : scope.keyword + scope.semantic - scope.both;
    }
    return complete ? countItems(filter) : undefined;
  }
  return { ...summary, count };
}

export { formulaMethod };

export function featureResultSources(plan: RetrievalPlan): ResultSource[] {
  const { displayIds } = buildFeatureTree(plan);
  const features = new Map(plan.features.map(feature => [feature.id, feature.text]));
  return plan.routes.map((route, index) => {
    const featureId = route.purpose === "TOPIC" ? undefined : route.featureId;
    const label = featureId ? (plan.targetStructure && displayIds.get(featureId)) || featureId : "检索式 " + (index + 1);
    const formula = reportFeatureFormula(route);
    const title = (featureId ? features.get(featureId) : route.searchModes && positiveText(formula)) || route.label || label;
    const method = route.formulaMode === "manual" ? formulaMethod(formula) : reportSearchMode(route);
    const preferredIpc = preferredFeatureIpc(route);
    const formulaSet = reportFormulaSet(route);
    return { id: route.id, featureId, label, title, formula, method, ...(formulaSet ? { formulaSet } : {}), ...(preferredIpc ? { preferredIpc } : {}) };
  });
}

type SearchState = Pick<ReportWorkflowContext, "retrievalPlan" | "manualSearch" | "generatedFormula">;

export function formulaLabels(formula: string, sources: ResultSource[], connector: "OR" | "AND" = "OR"): FormulaLabels | undefined {
  if (!sources.length || sources.some(source => !source.featureId && !source.formulaSet)) return;
  return { formula, connector, features: sources.map(source => ({
    label: source.label, title: source.title, featureId: source.featureId,
    ...(source.formulaSet ? { formulaSet: source.formulaSet } : {}),
    ...(!source.featureId && !positiveText(source.formula) ? { vectorText: null } : {}),
    ...(source.preferredIpc ? { preferredIpc: source.preferredIpc } : {}),
    formula: sources.length === 1 ? formula : source.formula,
  })) };
}

export function featureStrategy(plan: RetrievalPlan, connector: "AND" | "OR" = "OR", legacySolution = ""): SearchStrategy {
  const formula = featurePlanFormula(plan, connector);
  const labels = formulaLabels(formula, featureResultSources(plan), connector);
  const exploration = labels || legacySolution ? featureExploration(labels, legacySolution) : undefined;
  if (exploration?.solutionText) exploration.includeSolution = true;
  return sharedSearch({ formula, formulaLabels: labels, exploration,
    topic: "技术特征检索", explanation: "", keywords: [], ipcCodes: [], keywordMatch: "all", limit: 20, sortBy: "relevance" });
}

export function explorationSources(strategy: Partial<SearchStrategy>, semantic = true): ResultSource[] {
  const sources: ResultSource[] = [];
  for (const { unit, lexicalIndex, semanticIndex } of sourceUnits(retrievalUnits(strategy))) {
    const manual = unit.id === "manual";
    const info = { formulaId: unit.id, featureId: unit.featureId, label: unit.label,
      title: manual || unit.id === "solution" ? "" : unit.title, formula: unit.formula, preferredIpc: unit.preferredIpc };
    if (lexicalIndex >= 0) {
      if (manual) sources.push(...strategyResultSources(strategy));
      else if (unit.formulaSet) {
        for (const entry of formulaEntries(unit.formulaSet)) sources.push({ ...info, formula: entry.formula,
          id: unit.id + ":" + entry.type, method: entry.type, channelLabel: "检索式命中" });
      } else sources.push({ ...info, id: unit.id + ":keyword", method: "formula", channelLabel: "检索式命中" });
    }
    if (semantic && strategy.exploration?.mode !== "formula" && semanticIndex >= 0)
      sources.push({ ...info, id: unit.id + ":semantic", method: "semantic", channelLabel: "语义命中",
        formulaId: manual && sources.length !== 1 ? undefined : unit.id });
  }
  return sources;
}

/** 仅从实际执行的检索式构造可独立筛选的分支。手写式没有特征信息时沿用原式编号。 */
export function strategyResultSources(strategy: Partial<SearchStrategy>, semantic = false): ResultSource[] {
  const formula = strategy.formula || "";
  const labels = strategy.formulaLabels?.formula === formula ? strategy.formulaLabels.features.map(({ label, title }) => ({ label, title })) : [];
  const groups = independentFormulaGroups(formula);
  if (groups.length) return groups.map((group, index) => ({
    id: "formula-group:" + index, label: "检索式 " + (index + 1), title: "", formula: group, method: formulaMethod(group),
    ...(labels.length === groups.length ? labels[index] : {}),
  }));
  const keywords = formatKeywordExpression(strategy);
  const ipc = strategy.ipcCodes?.join(" OR ");
  const method = formula ? formulaMethod(formula) : ipc ? keywords ? "keywords_ipc" : "ipc"
    : keywords ? "keywords" : "conditions";
  const source: ResultSource = {
    id: "manual:keyword", formulaId: "manual", method,
    label: formula || keywords || ipc ? "检索式 1" : "其他条件", title: "",
    formula: formula || (keywords && ipc ? "(" + keywords + ") AND (" + ipc + ")" : keywords || ipc || ""),
    ...(labels.length === 1 ? labels[0] : {}),
  };
  return semantic ? [source, { ...source, id: "manual:semantic", method: "semantic", formula: "" }] : [source];
}

/** 筛选外层并集时只保留选中的原始分支，分页也使用相同范围。 */
export function filteredFormula(formula: string, sources: ResultSource[], filter: ResultFilter) {
  const selected = filterResultSources(sources, filter);
  if (!selected.length || selected.length === sources.length || !sources.every(source => source.id.startsWith("formula-group:")))
    return formula;
  return selected.map(source => source.formula).join(" OR ");
}

/** 独立检索会重写所选 OR 子式。后端返回的分组序号相对于本次子式，显示和再筛选时仍使用原编号。 */
export function strategyPageSourceIds(sources: ResultSource[], filter: ResultFilter,
  hit: { retrievalRouteIds?: string[]; matchSources?: ("keyword" | "semantic")[] }) {
  if (sources.length && sources.every(source => source.id.startsWith("formula-group:"))) {
    const selected = filterResultSources(sources, filter);
    if (selected.length === 1) return [selected[0].id];
    return (hit.retrievalRouteIds ?? []).flatMap(id => {
      const group = /^formula-group:(\d+)$/.exec(id);
      const source = group && selected[Number(group[1])];
      return source ? [source.id] : [];
    });
  }
  if (hit.retrievalRouteIds?.length) return hit.retrievalRouteIds;
  if (hit.matchSources?.length) return hit.matchSources.map(method => "manual:" + method);
  return hit.retrievalRouteIds?.length ? hit.retrievalRouteIds : ["manual:keyword"];
}

/** 以执行时的计划和专利的实际来源标识为准，不从题摘或专利自己的分类号猜测。 */
export function reportResultSources(state: SearchState, ids: Set<string>): ResultSource[] {
  const options = state.manualSearch?.exploration;
  if (options && state.manualSearch && !state.manualSearch.docNumber && !ids.has("manual")) {
    return explorationSources(state.manualSearch, options.mode !== "formula").map(source =>
      source.method === "formula" ? { ...source, method: formulaMethod(source.formula) } : source);
  }
  if (!state.manualSearch && state.retrievalPlan?.mode === "feature-semantic") {
    const sources = featureResultSources(state.retrievalPlan);
    return sources.flatMap(source => {
      const lexical = { ...source, id: source.id + ":keyword", formulaId: source.id };
      const semantic = { ...source, id: source.id + ":semantic", formulaId: source.id, method: "semantic" as const, formula: "" };
      return [lexical, semantic].filter(item => ids.has(item.id));
    });
  }
  const manual = state.manualSearch;
  const formula = manual?.formula || state.generatedFormula || "";
  const sources = strategyResultSources({ ...manual, formula }, true).filter(source => ids.has(source.id));
  for (const id of ["manual", "confirmed-formula", "manual:keyword"]) {
    if (!ids.has(id) || sources.some(source => source.id === id)) continue;
    const [first] = strategyResultSources({ ...manual, formula });
    sources.push(first.id.startsWith("formula-group:")
      ? { id, label: "完整检索式", title: "", formula, method: formulaMethod(formula) }
      : { ...first, id });
  }
  return sources;
}
