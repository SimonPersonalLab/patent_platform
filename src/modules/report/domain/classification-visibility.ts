/** 复核页保留所有记录。生成报告时，人工确认的 X、Y、A 优先于尚未确认的模型候选。 */
export function isClassificationVisible(classification: { category: string; candidateCategory?: string; manualReview?: unknown }) {
  return classification.category !== "EXCLUDE" &&
    !(classification.category === "REVIEW_REQUIRED" && classification.candidateCategory === "EXCLUDE" && !classification.manualReview);
}
