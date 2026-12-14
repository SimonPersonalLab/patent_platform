export type FeatureMatchSummary = {
  retrievalMatchedFeatureCount?: number;
  retrievalFeatureTotal?: number;
  preliminaryCategory?: "X" | "Y" | "A" | "UNDETERMINED";
  matchedFeatureCount?: number;
  partialFeatureCount?: number;
  evaluatedFeatureCount?: number;
  featureMatchStatus?: "completed" | "insufficient" | "pending";
};

export function ReportFeatureMatchSummary({ patent }: { patent: FeatureMatchSummary }) {
  if (typeof patent.retrievalMatchedFeatureCount === "number") return <p className="text-sm text-muted-foreground">
    检索命中 {patent.retrievalMatchedFeatureCount}/{patent.retrievalFeatureTotal ?? 0} 项一级特征
    {patent.preliminaryCategory && patent.preliminaryCategory !== "UNDETERMINED" ? `，程序初判 ${patent.preliminaryCategory}` : "，程序初判待定"}（最终类别以全文和技术关系核查为准）
  </p>;
  if (!patent.featureMatchStatus) return null;
  if (patent.featureMatchStatus === "pending")
    return <p className="text-sm text-muted-foreground">初筛特征匹配待核对</p>;
  return <p className="text-sm text-muted-foreground">
    初筛完整匹配 {patent.matchedFeatureCount ?? 0}/{patent.evaluatedFeatureCount ?? 0} 项一级特征（按标题摘要）
    {!!patent.partialFeatureCount && `，另有 ${patent.partialFeatureCount} 项部分匹配，待全文核对`}
    {patent.featureMatchStatus === "insufficient" ? "，部分信息不足，待全文核对" : ""}
  </p>;
}
