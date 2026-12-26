import type { ReportWorkflowContext } from "../contracts";
import { isClassificationVisible } from "./classification-visibility";
import { scopeText } from "./manual-target-categories";

type ComparisonRow = NonNullable<ReportWorkflowContext["classifications"]>[number] & {
  scopeId?: string;
  scopeLabel?: string;
  scopeDescription?: string;
};

/** 将逐方案保存的分类与文献元数据合并，供预览、导出和结论共用。 */
export function getReportComparisonRows(
  state: Pick<ReportWorkflowContext, "classifications" | "agentTargetClassifications">,
): ComparisonRow[] {
  const generalRows = state.classifications || [];
  const patents = new Map(generalRows.map(({ patent }) => [patent.id, patent]));
  const scoped = state.agentTargetClassifications;
  const scopedRows = (scoped?.outputs || []).flatMap(output => output.results.flatMap(({ documentId, classification }) => {
    const patent = patents.get(documentId);
    if (!patent) return [];
    return [{
      patent, classification, scopeId: output.targetId,
      scopeLabel: output.partial ? `${output.label}（仅明确部分）` : output.label,
      ...(output.manualScope ? { scopeDescription: scopeText(output.manualScope) } : {}),
    }];
  }));
  if (!scopedRows.length) return generalRows.filter(row => isClassificationVisible(row.classification));

  const coveredIds = new Set(scopedRows.map(row => row.patent.id));
  const remainingEvidence = scoped?.evidenceOnly
    ? generalRows.filter(row => !coveredIds.has(row.patent.id))
    : [];
  return [...scopedRows, ...remainingEvidence].filter(row => isClassificationVisible(row.classification));
}
