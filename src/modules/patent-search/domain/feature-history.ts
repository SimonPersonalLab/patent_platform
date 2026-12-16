import type { RetrievalPlan } from "../contracts/retrieval";
import { validateWorkbenchFormula } from "./formula";
import { MAX_FORMULA_KEYWORDS, type KeywordRelationGroup } from "./formula-builder";
import { featurePlanFormula, readReportFormula, reportFeatureFormula } from "@/modules/report/domain/report-keyword-formula";

/** 逐特征检索执行各路线的并集。旧快照的 formula 仅保存了首条，恢复时也要从完整计划重建。 */
export function featureHistoryFields(plan: RetrievalPlan, ipcList: { code: string; name: string }[] = []) {
  // 按实际检索式提取摘要，避免写入已停用的 IPC 或仅 IPC 模式下保留的候选关键词。
  const clauses = plan.routes.map(reportFeatureFormula);
  const parts = clauses.map(clause => readReportFormula(clause, MAX_FORMULA_KEYWORDS, true));
  const keywords = [...new Set(parts.flatMap(part => part.keywords))].slice(0, 30);
  const codes = [...new Set(parts.flatMap(part => part.ipcCodes))].slice(0, 20);
  const names = new Map(ipcList.map(item => [item.code, item.name]));
  let formula: string | null = clauses.length === 1 ? clauses[0] : featurePlanFormula(plan);
  try { validateWorkbenchFormula(formula); }
  catch (error) {
    if (clauses.length < 2) throw error;
    clauses.forEach(validateWorkbenchFormula);
    // 各条有效，但合并后可能超过工作台的长度或复杂度限制。仅保留完整计划，不能截断检索式。
    formula = null;
  }
  const selectedTemplate = !keywords.length ? "ipc-only" : codes.length ? "ipc-keywords" : "keywords-only";
  return {
    formula, keywords, keywordGroups: [] as KeywordRelationGroup[],
    ipcList: codes.map(code => ({ code, name: names.get(code) ?? "" })),
    selectedTemplate,
  } as const;
}
