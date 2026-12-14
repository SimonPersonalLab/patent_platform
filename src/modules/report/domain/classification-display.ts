type AnalysisRow = { classification: { category: string; riskFlags?: readonly string[] } };

/** 仅未完成的分析允许重试，分类意见分歧和硬性条件未通过仍交人工复核。 */
export function hasRetryableAnalyses(
  classifications: readonly AnalysisRow[],
  targetRows: readonly AnalysisRow[],
  evidenceOnly = false,
) {
  const incomplete = ({ classification }: AnalysisRow) =>
    classification.category === "REVIEW_REQUIRED" &&
    classification.riskFlags?.some(flag =>
      flag === "CLASSIFICATION_INCOMPLETE" || flag === "COMBINATION_ANALYSIS_INCOMPLETE",
    );
  return targetRows.some(incomplete) ||
    ((!targetRows.length || evidenceOnly) && classifications.some(incomplete));
}

const disclosureLabels: Readonly<Record<string, string>> = {
  EXPLICIT: "原文明确披露",
  IMPLICIT_DIRECT: "原文可直接推知",
  PARTIAL: "部分披露",
  NOT_FOUND: "未找到对应披露",
  UNCERTAIN: "证据待确认",
  CONFLICT: "证据存在冲突",
};

const booleanFields: Record<string, readonly [label: string, whenTrue: string, whenFalse: string]> = {
  xNoveltyEvaluated: ["X 新颖性分析", "已完成", "尚未完成"],
  xInventivenessEvaluated: ["单篇创造性分析", "已完成", "尚未完成"],
  yEvaluated: ["Y 组合分析", "已完成", "尚未完成"],
  combinationAnalysisComplete: ["跨文献组合分析", "已完成", "尚未完成"],
  materiallyRelevant: ["实质技术关联", "已确认", "尚未确认"],
  sameCoherentSolution: ["同一完整方案", "已确认", "尚未确认"],
  relationshipsPreserved: ["必要技术关系", "已核实", "尚未核实"],
  sequencePreserved: ["必要步骤顺序", "已核实", "尚未核实"],
  parameterLimitsPreserved: ["必要参数限制", "已核实", "尚未核实"],
};

const labels: Record<string, string> = {
  ...Object.fromEntries(Object.entries(booleanFields).map(([field, [label]]) => [field, label])),
  "yCombinationAnalysis.status": "Y 组合分析状态",
  "yCombinationAnalysis.reason": "Y 组合分析理由",
  yCombinationAnalysis: "Y 组合分析",
  aRelevanceReason: "A 类技术关联理由",
  unresolvedKeyIssues: "关键待核对事项",
  analysisScope: "已评估范围",
  combinationIssues: "组合分析待核对事项",
  combinationDocumentIds: "组合文献编号",
  extractionFailedDocumentIds: "证据尚未提取的文献编号",
  claimTexts: "权利要求原文",
  factIssues: "证据核对事项",
  judgmentPath: "分类依据",
  disclosureStatus: "披露状态",
  featureId: "技术特征编号",
  relationId: "技术关系编号",
  evidenceIds: "原文证据编号",
  X_NOVELTY: "X 类新颖性",
  X_INVENTIVENESS: "X 类单篇创造性",
  Y_COMBINATION: "Y 类文献组合",
  A_BACKGROUND: "A 类背景技术",
  REVIEW_REQUIRED: "待复核",
  EXCLUDE: "不纳入报告",
  NOT_EVALUATED: "尚未分析",
  NOT_SUPPORTED: "已分析，未发现支持依据",
  SUPPORTED: "有证据支持",
  UNRESOLVED: "尚无法确定",
  true: "是",
  false: "否",
  ...disclosureLabels,
};

const knownTerm = new RegExp(`\\b(?:${Object.keys(labels).map(term => term.replaceAll(".", "\\.")).join("|")})\\b`, "gu");
const booleanAssignment = new RegExp(
  `(?:(将|把)\\s*)?[\\x60"'“‘]?\\b(${Object.keys(booleanFields).join("|")})\\b[\\x60"'”’]?` +
  `\\s*(?:标记为|标为|设置为|设为|填写为|填为|等于|为|是|[:：=]+)\\s*[\\x60"'“‘]?\\b([Tt]rue|[Ff]alse)\\b[\\x60"'”’]?`,
  "gu",
);

/** 仅处理面向用户的分类说明，保留存储字段、专利编号和原文引用。 */
export function formatClassificationExplanation(text: string): string {
  return text.replace(booleanAssignment, (_match, marker: string | undefined, field: string, value: string) => {
    const [label, whenTrue, whenFalse] = booleanFields[field];
    const state = value.toLowerCase() === "true" ? whenTrue : whenFalse;
    return marker ? `${marker}${label}标记为${state}` : `${label}${state}`;
  }).replace(knownTerm, term => labels[term]);
}

export function formatDisclosureEvidence(text: string): string {
  return text.replace(/^([A-Z_]+)[ \t]*[:：][ \t]*/u, (prefix, status: string) =>
    disclosureLabels[status] ? `${disclosureLabels[status]} ` : prefix).trim();
}
