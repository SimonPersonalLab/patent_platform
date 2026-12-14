import type { TargetStructure } from "../contracts/target-structure";
import { classifyDocumentsRelevance, createReviewRequiredResult } from "./services/document-relevance-classification/service";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";

type Classify = typeof classifyDocumentsRelevance;

/** 多方案沿用 A 事实提取、B 分类、C 复核，不切换到 X/Y/A 分阶段分类器。 */
export async function classifyAgentTargets(
  structure: TargetStructure,
  references: Parameters<Classify>[1],
  scopes: Array<{ targetId: string; label: string; partial: boolean }>,
  classify: Classify = classifyDocumentsRelevance,
) {
  const outputs = [];
  for (const target of structure.targets) {
    assertOperationActive();
    const features = structure.features.filter(feature => target.featureIds.includes(feature.id));
    const relations = structure.relations.filter(relation => target.relationIds.includes(relation.id));
    const scope = scopes.find(item => item.targetId === target.id);
    const targetText = features.map(feature => [feature.text, ...(feature.citations || []).map(item => item.quote)].join("\n")).join("\n");
    let results;
    try {
      results = await classify(targetText, references, undefined,
        new Map(references.map(reference => [reference.id, { id: reference.id, proceed: true, reason: "按独立方案由智能体核对", matchedFeatureIds: [] }])),
        features.map(feature => ({ id: feature.id, text: feature.text, importance: "KEY" as const, isInnovation: false })),
        new Map(), relations, { commonKnowledge: structure.commonKnowledge || [], featureContext: features });
    } catch (error) {
      assertOperationActive();
      recordProcessError("report.agent_target_classification", error);
      results = references.map(() => createReviewRequiredResult("本方案智能体核对未完成，请重试分析；未切换其他判断方案。"));
    }
    outputs.push({ targetId: target.id, label: scope?.label || `技术方案 ${outputs.length + 1}`, partial: scope?.partial || false,
      results: references.map((reference, index) => ({ documentId: reference.id, classification: results[index] || createReviewRequiredResult("智能体未返回该文献的核对结果。") })) });
  }
  return outputs;
}
