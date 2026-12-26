import type { FormulaLabels } from "@/modules/patent-search/contracts/agent";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { parsePatentFormula, type PatentFormulaNode, validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { compactFeatureFormula, simplifyPatentFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { applyReportFormula, originalPlanFormula, preferredFeatureIpc, reportFeatureFormula } from "./report-keyword-formula";

// 以跳转时的原式为准。生成页之后修改的内容不能覆盖已经打开的检索条件。
export function featureInputPlan(labels: FormulaLabels, original?: RetrievalPlan | null): RetrievalPlan | undefined {
  try {
    const features: RetrievalPlan["features"] = labels.features.map((item, index) => ({
      id: item.featureId || "F" + (index + 1), text: item.title, importance: "KEY", isInnovation: false, synonyms: [],
    }));
    const routes = labels.features.map((item, index) => {
      const feature = features[index];
      const previous = original?.routes.find(row => row.featureId === feature.id);
      const formula = item.formula!;
      if (previous && preferredFeatureIpc(previous)?.join() === item.preferredIpc?.join() && original?.features.some(f => f.id === feature.id && f.text === feature.text)) {
        const raw = reportFeatureFormula(previous);
        if (raw === formula || simplifyPatentFormula("(" + raw + ")") === formula || compactFeatureFormula("(" + raw + ")") === formula) return previous;
      }
      const route: RetrievalPlan["routes"][number] = { id: "condition-" + index, featureId: feature.id,
        purpose: "SEMANTIC", label: item.label, keywordMatch: "all", keywords: [], ipcCodes: [] };
      const parsed = applyReportFormula(route, formula);
      if (item.preferredIpc?.length && parsed.searchMode === "keywords")
        return { ...parsed, ipcPolicy: "prefer" as const, ipcCodes: item.preferredIpc, searchMode: "keywords_ipc" as const };
      return parsed;
    });
    return { mode: "feature-semantic", features, routes };
  } catch { return undefined; }
}

export function editedFeatureInput(plan: RetrievalPlan, labels: FormulaLabels) {
  const formula = compactFeatureFormula(originalPlanFormula(plan, labels.connector));
  validateWorkbenchFormula(formula);
  const features = labels.features.map((item, i) => ({
    ...item, preferredIpc: preferredFeatureIpc(plan.routes[i]), formula: plan.routes.length === 1 ? formula : reportFeatureFormula(plan.routes[i]),
  }));
  return { formula, formulaLabels: { ...labels, formula, features } };
}

// 与向量查询相同，只显示能在检索前限定的 IPC 条件。混合 OR 中无须匹配 IPC 时不显示范围。
export function vectorScopeLabel(formula: string) {
  function describe(node: PatentFormulaNode, negated = false): string {
    if (node.type === "not") return describe(node.child, !negated);
    if (node.type === "term") return node.field === "IPC" ? (negated ? "NOT " : "") + node.value : "";
    const left = describe(node.left, negated), right = describe(node.right, negated);
    const and = (node.type === "and") !== negated;
    if (!left || !right) return and ? left || right : "";
    if (left === right) return left;
    return "(" + left + (and ? " AND " : " OR ") + right + ")";
  }
  try { return describe(parsePatentFormula(formula, "FULL")); }
  catch { return ""; }
}
