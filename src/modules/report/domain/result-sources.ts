import { z } from "zod";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { parsePatentFormula, type PatentFormulaNode } from "@/modules/patent-search/domain/formula";
import { independentFormulaGroups } from "@/modules/patent-search/domain/formula-groups";
import type { ReportWorkflowContext } from "../contracts";
import { buildFeatureTree } from "./feature-tree";
import { reportFeatureFormula, reportSearchMode } from "./report-keyword-formula";

export const methodLabels = {
  keywords: "关键词检索", ipc: "仅 IPC", keywords_ipc: "关键词 + IPC",
  semantic: "语义补充", formula: "布尔检索式", conditions: "其他条件",
};
export const resultFilterSchema = z.object({
  routeId: z.string().min(1).max(512).optional(),
  featureId: z.string().min(1).max(512).optional(),
  method: z.enum(["keywords", "ipc", "keywords_ipc", "semantic", "formula", "conditions"]).optional(),
});
export type ResultFilter = z.infer<typeof resultFilterSchema>;
export type ResultSource = {
  id: string;
  featureId?: string;
  label: string;
  title: string;
  formula: string;
  method: keyof typeof methodLabels;
};

/** 同一篇可能命中多条路线。多个筛选条件必须由同一条路线满足。 */
export function filterResultSources(sources: ResultSource[], filter: ResultFilter) {
  return sources.filter(source => (!filter.method || filter.method === source.method)
    && (!filter.featureId || filter.featureId === source.featureId)
    && (!filter.routeId || filter.routeId === source.id));
}

// 只有条件在每个正向分支都必选时才标为联合检索。排除分类号不算 IPC 命中。
export function formulaMethod(formula: string): ResultSource["method"] {
  const text = 1, ipc = 2, other = 4;
  function fields(node: PatentFormulaNode, negative = false): number {
    if (node.type === "not") return fields(node.child, !negative);
    if (node.type === "term") {
      if (negative) return 0;
      if (node.field === "IPC") return ipc;
      return ["PN", "PA", "CPC"].includes(node.field) ? other : text;
    }
    const a = fields(node.left, negative), b = fields(node.right, negative);
    if ((node.type === "and") !== negative) return a | b;
    return a === b ? a : other;
  }
  try {
    const required = fields(parsePatentFormula(formula));
    if (required === (text | ipc)) return "keywords_ipc";
    if (required === text) return "keywords";
    if (required === ipc) return "ipc";
  } catch { /* 未能还原字段的旧式保留为整式 */ }
  return "formula";
}

export function featureResultSources(plan: RetrievalPlan): ResultSource[] {
  const { displayIds } = buildFeatureTree(plan);
  const features = new Map(plan.features.map(feature => [feature.id, feature.text]));
  return plan.routes.map((route, index) => {
    const featureId = route.purpose === "TOPIC" ? undefined : route.featureId;
    const label = featureId ? (plan.targetStructure && displayIds.get(featureId)) || featureId : "检索式 " + (index + 1);
    const title = featureId && features.get(featureId) || route.label;
    const formula = reportFeatureFormula(route);
    const method = route.formulaMode === "manual" ? formulaMethod(formula) : reportSearchMode(route);
    return { id: route.id, featureId, label, title, formula, method };
  });
}

type SearchState = Pick<ReportWorkflowContext, "retrievalPlan" | "manualSearch" | "generatedFormula">;

/** 以执行时的计划和专利的实际来源标识为准，不从题摘或专利自己的分类号猜测。 */
export function reportResultSources(state: SearchState, ids: Set<string>): ResultSource[] {
  if (!state.manualSearch && state.retrievalPlan?.mode === "feature-semantic") {
    const sources = featureResultSources(state.retrievalPlan);
    return sources.flatMap(source => {
      const lexical = { ...source, id: source.id + ":keyword" };
      const semantic = { ...source, id: source.id + ":semantic", method: "semantic" as const, formula: "" };
      return [lexical, semantic].filter(item => ids.has(item.id));
    });
  }
  const manual = state.manualSearch;
  const formula = manual?.formula || state.generatedFormula || "";
  const groups = independentFormulaGroups(formula);
  const sources: ResultSource[] = groups.map((group, index) => ({
    id: "formula-group:" + index, label: "检索式 " + (index + 1), title: "", formula: group, method: formulaMethod(group),
  })).filter(source => ids.has(source.id));
  const hasKeywords = manual?.keywords?.length || manual?.keywordExpression;
  const method = formula ? formulaMethod(formula) : manual?.ipcCodes?.length ? hasKeywords ? "keywords_ipc" : "ipc"
    : hasKeywords ? "keywords" : "conditions";
  for (const id of ["manual", "manual:keyword", "confirmed-formula"]) {
    if (ids.has(id)) sources.push({ id, label: "", title: "", formula, method });
  }
  if (ids.has("manual:semantic")) sources.push({ id: "manual:semantic", label: "", title: "", formula: "", method: "semantic" });
  return sources;
}
