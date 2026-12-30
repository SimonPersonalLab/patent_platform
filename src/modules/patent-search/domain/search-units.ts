import type { FormulaLabels, SearchStrategy } from "../contracts/agent";
import { initialExploration, type Exploration } from "../contracts/exploration";
import { parsePatentFormula, type PatentFormulaNode } from "./formula";
import { compactFeatureFormula, simplifyPatentFormula } from "./formula-simplifier";
import { unionFormula, type FormulaSet } from "./formula-set";
import { keywordFieldFormula } from "./keyword-expression";

export type SearchUnit = {
  id: string; label: string; title: string; formula: string; featureId?: string;
  members?: string[];
  formulaSet?: FormulaSet;
  combinedFeatures?: SearchUnit[];
  vectorText?: string | null;
  preferredIpc?: string[];
  lexicalOnly?: boolean;
  semanticOnly?: boolean;
};

// 向量描述可单独编辑，技术特征的原名始终用于结果筛选和报告。
export function vectorText(feature: { title: string; vectorText?: string | null }) {
  return (feature.vectorText === undefined ? feature.title : feature.vectorText ?? "").trim();
}

// 召回与报告共用同一段语义输入。AND 组合均分长度，后续仍逐项核验完整描述。
export const semanticInputLimit = 4000;
export function semanticQueryText(unit: SearchUnit) {
  if (!unit.members) return vectorText(unit).slice(0, semanticInputLimit);
  const perMember = Math.floor(semanticInputLimit / unit.members.length) - 1;
  return unit.members.map(text => text.slice(0, perMember)).join("\n");
}

export function featureText(labels: FormulaLabels, custom = "") {
  return labels.features.every(item => item.vectorText === null)
    ? custom.trim().slice(0, 120000)
    : labels.features.map(vectorText).filter(Boolean).join("\n").slice(0, 120000);
}

// 原式由用户选择时保存，不根据化简后的 OR（可能仅为同义词）猜测技术特征。
export function featureUnits(formula: string, labels?: FormulaLabels): SearchUnit[] {
  if (!labels?.connector || labels.formula !== formula || !labels.features.length) return [];
  const parts: SearchUnit[] = [];
  for (const feature of labels.features) {
    if (!feature.formula || !feature.title.trim()) return [];
    if (feature.formulaSet) {
      const union = unionFormula(feature.formulaSet);
      if (union !== feature.formula && compactFeatureFormula("(" + union + ")") !== feature.formula
        && simplifyPatentFormula("(" + union + ")") !== feature.formula) return [];
    }
    parts.push({ ...feature, id: "unit:" + parts.length, formula: feature.formula });
  }
  const original = parts.map(part => "(" + part.formula + ")").join(" " + labels.connector + " ");
  if (parts.length === 1 ? parts[0].formula !== formula
    : original !== formula && simplifyPatentFormula(original) !== formula && compactFeatureFormula(original) !== formula) return [];
  if (labels.connector === "OR" || parts.length === 1)
    return parts.map(part => vectorText(part) ? part : { ...part, lexicalOnly: true });
  const combined = (items: SearchUnit[]): SearchUnit => ({
    id: "unit:0", formula, preferredIpc: items.flatMap(part => part.preferredIpc ?? []),
    label: items.map(part => part.label).join(" + "), title: items.map(part => part.title).join("、"),
    members: items.map(vectorText),
    ...(parts.some(part => part.formulaSet) ? { combinedFeatures: parts } : {}),
  });
  const active = parts.filter(part => vectorText(part));
  if (active.length === parts.length) return [combined(parts)];
  // AND 的原式始终完整执行。语义命中仅归属仍参与比对的特征。
  const lexical = { ...combined(parts), members: undefined, lexicalOnly: true };
  if (!active.length) return [lexical];
  const semantic = active.length === 1 ? active[0] : combined(active);
  return [lexical, { ...semantic, id: "unit:1", formula, semanticOnly: true }];
}

// 纯分类、申请人、公开号和排除词不能充当语义描述。
export function positiveText(formula: string) {
  const terms = new Set<string>();
  function visit(node: PatentFormulaNode) {
    if (node.type === "not") return;
    if (node.type === "term") {
      if (["FULL", "TI", "TIAB", "AB", "CL", "DESC"].includes(node.field)) terms.add(node.value);
    } else { visit(node.left); visit(node.right); }
  }
  try { visit(parsePatentFormula(formula, "FULL")); } catch { return ""; }
  return [...terms].join(" ");
}

export function featureExploration(labels: FormulaLabels | undefined, source: string): Exploration {
  const text = source.trim().slice(0, 120000);
  const features = labels && featureText(labels);
  // 方案原文只用于带入报告。旧记录需要整段检索时显式恢复 includeSolution。
  return { ...initialExploration(features ?? text), ...(features && text ? { solutionText: text } : {}) };
}

export function retainedUnits(formula: string, labels?: FormulaLabels, retain = false) {
  return featureUnits(retain && labels ? labels.formula : formula, labels);
}

// 服务端查询、快照回放与前端命中标签共用同一份有序路线。手改后的文本只执行一次。
export function retrievalUnits(strategy: Partial<SearchStrategy>): SearchUnit[] {
  const { exploration: options, formulaLabels: labels } = strategy;
  const formula = strategy.formula ?? "";
  const manual: SearchUnit = { id: "manual", label: "技术方案", title: options?.semanticText ?? "", formula };
  const features = retainedUnits(formula, labels, options?.retainFeatures);
  const active = features.filter(unit => !unit.lexicalOnly);
  if (options?.mode === "semantic") {
    if (active.length) return active.map(unit => ({ ...unit, formula: "", semanticOnly: true }));
    return [{ ...manual, semanticOnly: true }];
  }
  const detached = !!features.length && formula !== labels?.formula;
  const units = detached || !features.length ? [{ ...manual, lexicalOnly: detached }] : features;
  if (options?.mode === "formula") return units.filter(unit => !unit.semanticOnly);
  if (detached) units.push(...active.map(unit => ({ ...unit, formula, semanticOnly: true })));
  if (features.length && !active.length && options?.semanticText.trim()) {
    units.push({ id: "custom", label: "自定义语义", title: "", vectorText: options.semanticText, formula, semanticOnly: true });
  }
  const solution = options?.solutionText?.trim();
  if (solution && options?.includeSolution && !units.some(unit => !unit.lexicalOnly && vectorText(unit) === solution)) {
    units.push({ id: "solution", label: "整体技术方案", title: solution, formula, semanticOnly: true });
  }
  return units;
}

// AND 组合仍按整式检索。查询、分页和命中标签都只向参与核验的特征分配语义来源。
export function sourceUnits(units: SearchUnit[]) {
  const combined = units[0]?.combinedFeatures;
  if (combined && !units[0].semanticOnly) {
    const semanticIndex = units[0].lexicalOnly ? units.findIndex(unit => unit.id === "unit:1" && unit.semanticOnly) : 0;
    return [
      ...combined.map(unit => ({ unit, lexicalIndex: 0, semanticIndex: vectorText(unit) ? semanticIndex : -1 })),
      ...units.flatMap((unit, index) => index && index !== semanticIndex
        ? [{ unit, lexicalIndex: -1, semanticIndex: index }] : []),
    ];
  }
  return units.map((unit, index) => ({
    unit, lexicalIndex: unit.semanticOnly ? -1 : index, semanticIndex: unit.lexicalOnly ? -1 : index,
  }));
}

export function sharedSearch(strategy: SearchStrategy): SearchStrategy {
  if (strategy.docNumber || strategy.exploration?.mode === "semantic") return strategy;
  const formula = strategy.formula || (strategy.keywords.length ? keywordFieldFormula(strategy) : "");
  if (!formula) return strategy;
  const units = retainedUnits(formula, strategy.formulaLabels, strategy.exploration?.retainFeatures);
  const text = units.length && strategy.formulaLabels ? featureText(strategy.formulaLabels, strategy.exploration?.semanticText)
    : strategy.exploration?.semanticText.trim() || positiveText(formula);
  const options = strategy.exploration ?? initialExploration();
  return { ...strategy, formula, keywords: [], ipcCodes: [], keywordGroups: undefined, keywordExpression: undefined,
    exploration: { ...options, mode: strategy.exploration?.mode ?? (text ? "hybrid" : "formula"),
      semanticText: text.slice(0, 120000) } };
}
