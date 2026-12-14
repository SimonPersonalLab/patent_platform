/** 首轮全文关键词检索后默认进行向量补充，可显式切换为纯关键词。 */
export function getReportFeatureRetrievalMode(env: NodeJS.ProcessEnv = process.env): "keyword" | "hybrid" {
  const mode = env.REPORT_FEATURE_RETRIEVAL_MODE || "hybrid";
  if (mode !== "keyword" && mode !== "hybrid") throw new Error("REPORT_FEATURE_RETRIEVAL_MODE 只支持 keyword 或 hybrid。");
  return mode;
}
