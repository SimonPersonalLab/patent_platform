import type { ReportData } from "../contracts/export";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";

/** Word 和最终预览采用同一份引用文件与摘要文案。 */
export function formatReportReference(item: ReportData["searchResults"][number]) {
  const category = item.category === "REVIEW_REQUIRED" ? "待复核" : item.category;
  const referenceLines = item.publicationNumber
    ? [formatPublicationNumber({ docNumber: item.publicationNumber }), `/${item.title}`]
    : [item.title];
  const comparison = [
    item.reviewScope ? `评价方案：${item.reviewScope}` : "",
    item.similarities ? `相同点：${item.similarities}` : "",
    item.category !== "X" && item.differences ? `不同点：${item.differences}` : "",
  ].filter(Boolean);
  return { category, referenceLines, comparison };
}
