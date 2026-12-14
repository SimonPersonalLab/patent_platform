import { classificationDecisionV2Schema, classificationInputV2Schema } from "../contracts/classification-v2";

/** 仅检查证据链及结构前置条件，不代替专利实质判断。 */
export function validateClassificationDecision(input: unknown, candidate: unknown) {
  const data = classificationInputV2Schema.parse(input);
  const decision = classificationDecisionV2Schema.parse(candidate);
  const errors: string[] = [];
  const documents = new Set(data.documentIds);
  const evidence = new Map(data.evidence.map(item => [item.id, item]));
  if (documents.size !== data.documentIds.length || evidence.size !== data.evidence.length)
    errors.push("输入文献或证据编号重复");
  if (decision.targetId !== data.targetId || decision.targetVersion !== data.targetVersion)
    errors.push("评价对象或版本不匹配");
  const referencedDocuments: string[] = "documentId" in decision && decision.documentId ? [decision.documentId] : ("documentIds" in decision ? decision.documentIds || [] : []);
  if (referencedDocuments.some(id => !documents.has(id))) errors.push("引用了输入范围之外的文献");
  const checkedEvidence = (id: string) => {
    const item = evidence.get(id);
    return !!item && item.verified && item.kind === "DOCUMENT" && referencedDocuments.includes(item.documentId);
  };
  if (decision.evidenceIds.some(id => !checkedEvidence(id))) errors.push("证据不存在、未核验或不属于所引用文献");
  if (["X_NOVELTY_CANDIDATE", "X_INVENTIVENESS_CANDIDATE", "Y_COMBINATION_CANDIDATE", "A_CANDIDATE"].includes(decision.result) && !decision.evidenceIds.length)
    errors.push("候选分类缺少原文证据");
  if (decision.result === "X_NOVELTY_CANDIDATE" && (!decision.sameSolution || !decision.relationshipsPreserved))
    errors.push("新颖性判断缺少同一方案或技术关系依据");
  if (decision.result === "X_INVENTIVENESS_CANDIDATE" && decision.commonKnowledgeEvidenceIds.some(id => {
    const item = evidence.get(id);
    return !item || !item.verified || item.kind !== "COMMON_KNOWLEDGE";
  })) errors.push("公知常识证据未核验或不属于输入范围");
  if (decision.result === "X_INVENTIVENESS_CANDIDATE" && data.featureIds.length && decision.distinguishingFeatureIds.some(id => !data.featureIds.includes(id)))
    errors.push("X创造性区别特征不属于评价对象");
  if (decision.result === "Y_COMBINATION_CANDIDATE") {
    if (new Set(decision.documentIds).size < 2 || !decision.documentIds.includes(decision.closestDocumentId))
      errors.push("Y 组合至少需要两篇不同文献和有效的最接近文献");
    if (decision.documentIds.some(id => !decision.evidenceIds.some(eid => evidence.get(eid)?.documentId === id)))
      errors.push("Y 组合成员缺少已引用的原文证据");
    if (data.featureIds.length && decision.distinguishingFeatureIds.some(id => !data.featureIds.includes(id)))
      errors.push("Y 区别特征不属于评价对象");
  }
  if (decision.result === "A_CANDIDATE" && (!decision.xEvaluated || !decision.yEvaluated || decision.unresolvedKeyIssues.length))
    errors.push("X/Y 分析不完整或存在关键未决问题，不能判定 A");
  return { valid: errors.length === 0, errors, decision };
}
