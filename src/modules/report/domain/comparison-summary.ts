import { formatClassificationExplanation } from "./classification-display";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";

export type FeatureComparison = {
  targetFeature: string;
  referenceDisclosure: string;
  assessment: "已披露" | "未披露" | "部分披露";
};

export type ComparisonSummary = {
  similarities: string;
  differences: string;
};

/** 分类表、最终预览与导出统一使用当前类别的展示文案，保留原始比对记录。 */
export function getReportComparisonSummary(classification: { category: string; comparisonSummary?: ComparisonSummary; featureMappings?: FeatureComparison[] }): ComparisonSummary {
  const fallback = summarizeFeatureComparison(classification.featureMappings || []);
  const similarities = classification.comparisonSummary?.similarities.trim();
  const differences = classification.comparisonSummary?.differences.trim();
  return {
    similarities: similarities ? formatClassificationExplanation(similarities) : fallback.similarities,
    differences: classification.category === "X" ? "比对范围内未见实质技术差异"
      : differences ? formatClassificationExplanation(differences) : fallback.differences,
  };
}

function featureNames(items: FeatureComparison[]) {
  return [...new Set(items.map((item) => item.targetFeature.trim()).filter(Boolean))]
    .slice(0, 2)
    .map((text) => text.length > 100 ? `${text.slice(0, 100)}…` : text)
    .join("；");
}

/** 历史记录没有简短摘要时，依据逐项比对生成说明，不将不确定披露描述为确定差异。 */
export function summarizeFeatureComparison(mappings: FeatureComparison[]): ComparisonSummary {
  const shared = mappings.filter((item) => item.assessment === "已披露");
  const partial = mappings.filter((item) => item.assessment === "部分披露");
  const absent = mappings.filter((item) => item.assessment === "未披露" &&
    !/^(UNCERTAIN|CONFLICT)\b/.test(item.referenceDisclosure));
  const uncertain = mappings.filter((item) => /^(UNCERTAIN|CONFLICT)\b/.test(item.referenceDisclosure));
  const similarities = shared.length
    ? `双方均包含：${featureNames(shared)}。`
    : partial.length
      ? `部分内容相同，涉及：${featureNames(partial)}；尚未完整对应。`
      : "现有比对证据尚未确认具体相同点。";
  const differences = absent.length || partial.length
    ? `交底书中的${featureNames([...absent, ...partial])}，在对比文献中未见完整披露。`
    : uncertain.length
      ? `尚不能确认对比文献是否完整公开交底书中的${featureNames(uncertain)}。`
      : shared.length
        ? "已比对的技术特征中，未发现明确差异。"
        : "现有比对证据不足，尚无法确认具体差异。";
  return { similarities, differences };
}

export function formatPatentPublicationNumber(patent: {
  docNumber: string;
  country?: string;
  kind?: string;
  source?: "database" | "uploaded";
}) {
  const number = formatPublicationNumber(patent);
  if (!number || number.startsWith("用户上传：")) return "公开号未提供";
  return number;
}
