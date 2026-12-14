import type { ReportData } from "../contracts/export";

/** 页面与 Word 使用相同的模板三行，文件数按实际公开号去重，待复核不计作 X/Y。 */
export function formatEvaluationSummary(data: ReportData) {
  const count = (category: "X" | "Y") => new Set(data.searchResults.filter((item) => item.category === category).map((item) =>
    item.publicationNumber && item.publicationNumber !== "公开号未提供" ? item.publicationNumber.trim().toUpperCase() : item.id,
  )).size;
  const grade = /^[ABC]$/.test(data.proposalGrade) ? `${data.proposalGrade} 级` : data.proposalGrade;
  const enforceability = ({ 高: "易", 低: "难", 无: "无法取证", 待复核: "待复核" } as Record<string, string>)[data.enforceability || ""] || "/";
  const standard = data.evaluationAutomatic && typeof data.isStandardEssentialPatent === "boolean" ? data.isStandardEssentialPatent : data.standardAdaptation;
  const vehicle = data.evaluationAutomatic && typeof data.isUsedOnProduct === "boolean" ? data.isUsedOnProduct : data.vehicleApplication;
  const marker = (value: boolean) => data.evaluationConfirmed === false ? "/" : value ? "√" : "×";
  return {
    gradeLine: `提案等级：${grade}`,
    authorizationLine: `授权前景-${data.authorizationProspect}：X-${count("X")} 件，Y-${count("Y")} 件`,
    usageLine: `用途前景-${data.usageProspect}：标准适配-${marker(standard)}，取证难易-${enforceability}，车型应用：${marker(vehicle)}`,
  };
}
