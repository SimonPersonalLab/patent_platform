import type { ReportWorkflowContext } from "../contracts";
import { formatPatentPublicationNumber, getReportComparisonSummary } from "./comparison-summary";
import { getReportComparisonRows } from "./report-comparison-rows";
import { classificationReason } from "./manual-target-categories";

/** 不改写技术事实，只统一分段并去除模型重复生成的收尾结论。 */
export function formatConclusionBody(body: string) {
  let currentReference = "";
  return body.replace(/\r\n?/g, "\n")
    .replace(/^\s*主要改进点及创造性评述\s*[:：]\s*/, "")
    .replace(/(?:^|\n|(?<=[。；]))[ \t]*综上(?:所述)?[，,：:][\s\S]*$/, "")
    .trim()
    .replace(/(^|[。；;！？\n])([ \t]*)(对比文件\s*(\d+|[一二三四五六七八九十]+)\s*(?:[（(][^）)\n]+[）)]\s*)?)/g,
      (_match, boundary: string, space: string, lead: string, reference: string) => {
        const changed = currentReference && currentReference !== reference;
        currentReference = reference;
        return `${boundary}${changed ? "\n\n" : space}${lead}`;
      })
    .replace(/\n{3,}/g, "\n\n");
}

export function buildConclusionClosing(opening: string) {
  return `综上，${opening.trim().replace(/^根据(?:本次检索结果|现有材料)[，,]\s*/, "")}`;
}

/** 开头沿用已计算的评估结果，避免模型把用途前景不足误写成没有创新性。 */
export function buildConclusionOpening(evaluation: ReportWorkflowContext["evaluation"]) {
  if (!evaluation) return "现有材料尚不足以确定该方案的创新性，建议补充核验后再确定是否申请专利。";
  const innovation: Record<string, string> = {
    高: "根据本次检索结果，该方案具有较高创新性",
    中: "根据本次检索结果，该方案具有一定创新性",
    低: "根据本次检索结果，该方案创新性较低",
    无: "根据本次检索结果，该方案未体现足够的创新性",
  };
  const judgment = innovation[evaluation.authorizationProspect] || "根据现有材料，尚不能确定该方案的创新性";
  if (evaluation.applicationType === "不申请专利")
    return `${judgment}，${evaluation.usageProspect === "无" && evaluation.authorizationProspect !== "无" ? "但用途前景为无，" : ""}不建议申请专利。`;
  if (evaluation.manualReviewRequired || !["发明", "实用新型"].includes(evaluation.applicationType))
    return `${judgment}，建议完成待复核事项后再确定申请类型。`;
  return `${judgment}，建议申请${evaluation.applicationType}专利。`;
}

export function buildReportConclusionInput(state: ReportWorkflowContext) {
  const documents = getReportComparisonRows(state);
  const counts = { X: new Set<string>(), Y: new Set<string>(), A: new Set<string>(), REVIEW_REQUIRED: new Set<string>() };
  const retained = new Set<string>();
  const keyPatentAnalysis = documents.map(({ patent, classification, scopeLabel, scopeDescription }, index) => {
    const publicationNumber = formatPatentPublicationNumber(patent);
    const documentKey = publicationNumber === "公开号未提供" ? patent.id : publicationNumber.toUpperCase();
    retained.add(documentKey);
    if (classification.category !== "EXCLUDE") counts[classification.category].add(documentKey);
    const summary = getReportComparisonSummary(classification);
    return JSON.stringify({
      reference: `对比文件${index + 1}`, publicationNumber, title: patent.title,
      scope: scopeLabel,
      scopeDescription,
      category: classification.category === "REVIEW_REQUIRED" ? "待复核" : classification.category,
      similarities: summary.similarities,
      ...(classification.category === "X" ? {} : { differences: summary.differences }),
      classificationReason: classificationReason(classification),
      featureEvidence: classification.featureMappings || [],
      combinationDocumentIds: classification.category === "Y" ? classification.metrics?.combinationDocumentIds || [] : [],
      motivationReason: classification.category === "Y" && classification.metrics?.motivationReason || "未提供有效结合启示",
    });
  }).join("\n");
  return {
    searchTopic: state.evaluationConfirmation?.proposalName || state.strategy?.topic || state.disclosure.inventionName,
    searchResults: `${state.directReport ? `本次仅比对用户指定的 ${(state.selectedPatentIds?.length || 0) + (state.uploadedReferences?.length || 0)} 件文献，未执行专利检索` : `共检索到 ${state.searchResult?.total || 0} 件文献`}；保留 ${retained.size} 件，其中 X 类 ${counts.X.size} 件、Y 类 ${counts.Y.size} 件、A 类 ${counts.A.size} 件、待复核 ${counts.REVIEW_REQUIRED.size} 件。${documents.some(row => row.scopeId) ? "按类别统计同一文献在各方案中的结果，技术结论须对应其评价范围。" : "待复核文献仍保留在报告中。"}`,
    keyPatentAnalysis: keyPatentAnalysis || "本次未保留可用于技术比对的文献，不能据此宣称目标方案未被公开。",
    patentMap: [...new Set(documents.flatMap(({ patent }) => patent.ipcCodes || []))].slice(0, 20).join("、") || "暂无可用 IPC 分布数据。",
    innovationAssessment: [
      `授权前景：${state.evaluation?.authorizationProspect || "待复核"}；用途前景：${state.evaluation?.usageProspect || "待确认"}；申请类型：${state.evaluation?.applicationType || "待确定"}。`,
      ...(state.evaluation?.ruleTrace || []),
      ...(state.evaluation?.inventionPointAssessments || []).map((point) => `${point.name}：${point.prospect}；${point.reason}`),
    ].join("\n"),
    technicalSolution: state.disclosure.technicalSolution,
    protectionPoints: state.disclosure.protectionPoints || state.disclosure.keyTechnicalFeatures.join("；"),
    conclusionOpening: buildConclusionOpening(state.evaluation),
  };
}
