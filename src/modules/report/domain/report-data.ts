import { describeSearchFilters } from "./search-conditions";
import type { ReportData } from "../contracts/export";
import type { ReportWorkflowContext } from "../contracts";
import { getReportComparisonRows } from "./report-comparison-rows";
import { getCommonTechnologyReferences } from "./common-technology-references";
import { resolveReportEnforceability } from "./evaluation-confirmation";
import { reportIpcCodes, searchFormulaClassificationCodes } from "./report-keyword-formula";
import {
  formatPatentPublicationNumber,
  getReportComparisonSummary,
} from "./comparison-summary";

/** 最终预览与 DOCX 导出共用，避免展示内容与导出内容不同。 */
export function buildReportData(
  state: ReportWorkflowContext,
  conclusion = state.conclusion || "",
): ReportData {
  const comparisons = getReportComparisonRows(state);
  const included = new Set(comparisons.map(({ patent }) => patent.id));
  const reviewed = new Set(state.classifications?.map(({ patent }) => patent.id));
  const supplemental = state.additionalPatents?.filter(({ id }) => !reviewed.has(id) || included.has(id));
  const confirmed = state.evaluationConfirmation;
  const automatic = typeof confirmed?.isUsedOnProduct === "boolean" && typeof confirmed?.isStandardEssentialPatent === "boolean";
  const ipcCodes = state.retrievalPlan?.mode === "feature-semantic"
    ? [...new Set(state.retrievalPlan.routes.flatMap(reportIpcCodes))]
    : searchFormulaClassificationCodes(state.generatedFormula || "");
  return {
    evaluationConfirmed: Boolean(confirmed),
    evaluationAutomatic: automatic,
    ...(automatic ? {
      isUsedOnProduct: confirmed!.isUsedOnProduct,
      enforceability: resolveReportEnforceability(confirmed!, state.enforceabilityAssessment) || "待复核",
      isStandardEssentialPatent: confirmed!.isStandardEssentialPatent,
      applicationType: state.evaluation?.applicationType || "待计算",
      reviewStatus: state.evaluation?.proposalGrade === "不通过" ? "不通过" : state.evaluation?.manualReviewRequired ? "待复核" : state.evaluation ? "通过" : "待计算",
    } : {}),
    proposalName:
      confirmed?.proposalName ||
      state.disclosure.inventionName ||
      "专利检索报告",
    searchDate: state.reportDate || new Date().toLocaleDateString("zh-CN"),
    ipcList: ipcCodes.map(code => ({ code })),
    generatedFormula: state.directReport ? "直接比对用户指定文献，未执行检索" : [state.generatedFormula, ...describeSearchFilters(state.manualSearch),
      supplemental?.length ? "补充公开号 " + supplemental.map(formatPatentPublicationNumber).join("、") : ""].filter(Boolean).join("\n"),
    searchResults: [...comparisons
      .map(({ patent, classification, scopeId, scopeLabel }) => {
        const summary = getReportComparisonSummary(classification);
        return {
          id: patent.id,
          ...(scopeId ? { scopeId, scopeLabel } : {}),
          title: patent.title,
          applicant: patent.applicant,
          publicationNumber: formatPatentPublicationNumber(patent),
          publicationDate: patent.pubDate,
          relevance: 0,
          similarities: summary.similarities,
          differences: classification.category === "X" ? "" : summary.differences,
          category: classification.category as "X" | "Y" | "A" | "REVIEW_REQUIRED",
        };
      }), ...getCommonTechnologyReferences(state)],
    standardAdaptation:
      confirmed?.standardAdaptation ??
      confirmed?.isStandardEssentialPatent ??
      state.evaluationInput?.isStandardEssentialPatent ??
      false,
    vehicleApplication:
      confirmed?.vehicleApplication ??
      confirmed?.isUsedOnProduct ??
      state.evaluationInput?.isUsedOnProduct ??
      false,
    usageProspect:
      (automatic ? state.evaluation?.usageProspect : confirmed?.usageProspect || state.evaluation?.usageProspect) || "未确认",
    authorizationProspect:
      (!automatic && confirmed?.authorizationProspect) ||
      state.evaluation?.authorizationProspect ||
      "未确认",
    proposalGrade:
      (!automatic && confirmed?.proposalGrade) || state.evaluation?.proposalGrade || "未确认",
    conclusion,
  };
}

/** 导出模板保留完整检索范围，页面仅展示实际执行的检索式。 */
export function buildReportPreviewData(state: ReportWorkflowContext, conclusion?: string): ReportData {
  return {
    ...buildReportData(state, conclusion),
    generatedFormula: state.directReport ? "" : state.generatedFormula || state.manualSearch?.formula || "",
  };
}
