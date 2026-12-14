import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildFeatureTree } from "./feature-tree";

export const legacyStructureReviewReason = "技术方案归属尚未确定，或存在多个候选构思、替代分支；当前分类流程尚不支持分别确认和评价，不能将这些特征合并判定 X/Y/A。";
export const hasLocalMaterialChoice = (text: string) => /(?:采用|选用|使用).{1,100}(?:或者|或)|可替换为|可替代为/u.test(text);

/** 专利原文含多项权利要求而模型未拆出独立评价对象时，不能将全部特征视为单一权利要求。 */
export function hasUnscopedPatentClaims(plan?: RetrievalPlan): boolean {
  const structure = plan?.targetStructure;
  if (!structure || structure.schemeGroups.length > 1 || structure.features.length < 2) return false;
  const source = (structure.sourceBlocks || []).map(block => block.text).join("\n");
  const numberedClaims = [...source.matchAll(/权利要求\s*\d+/gu)];
  return numberedClaims.length >= 2 || (/权利要求书/u.test(source) && [...source.matchAll(/(?:^|\n)\s*\d+\s*[.、．:：]/gmu)].length >= 2);
}

/** 旧版分类器没有按评价对象和互斥分支分别判断的能力。 */
export function requiresStructuredClassificationReview(plan?: RetrievalPlan): boolean {
  const structure = plan?.targetStructure;
  // 单一技术方案的层级与关系由模型结合原文分析，不要求用户逐项确认关系。
  // 只有确实存在多个构思或替代分支时，才保留旧分类器的边界保护。
  return structure
    ? structure.schemeGroups.length > 1 || structure.alternatives.length > 0 || structure.features.some(feature => hasLocalMaterialChoice(feature.text)) || hasUnscopedPatentClaims(plan)
    : !!plan?.structureReviewRequired;
}

/** 使用实际触发条件解释分类拦截，构思及替代关系均为待核对的提取结果。 */
export function describeStructuredClassificationReview(plan?: RetrievalPlan): string[] {
  const structure = plan?.targetStructure;
  if (!structure) return plan?.structureReviewRequired
    ? ["旧报告标记了方案结构需要复核，未保存可用于区分构思或替代分支的结构信息。"]
    : [];

  const reasons: string[] = [];
  if (hasUnscopedPatentClaims(plan)) reasons.push("上传材料包含多项权利要求，但技术特征尚未归属到可独立评价的完整方案；请指定要评价的权利要求及其引用链，不能将全部特征拼接判断。");
  if (structure.schemeGroups.length > 1) {
    reasons.push(`模型识别到 ${structure.schemeGroups.length} 个候选技术构思（待核对）：${structure.schemeGroups.map(group => group.description).join("；")}。`);
  }
  if (structure.alternatives.length) {
    const displayIds = plan ? buildFeatureTree(plan).displayIds : new Map<string, string>();
    const features = new Map(structure.features.map(feature => [feature.id, feature]));
    for (const [index, alternative] of structure.alternatives.entries()) {
      const members = alternative.featureIds.map(id => {
        const feature = features.get(id);
        const label = displayIds.get(id);
        return feature ? `${label ? `${label} ` : ""}${feature.text}` : "未找到的特征";
      });
      reasons.push(`模型识别到替代分支 ${index + 1}（待核对）：${members.join("；")}。`);
    }
  }
  return reasons;
}
