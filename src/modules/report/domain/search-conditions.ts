import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";

export const MAX_SELECTED_PATENTS = 10;

// 保留独立的字段限制，避免把申请人或日期误作可执行的关键词。
export function describeSearchFilters(search?: SearchStrategy) {
  if (!search) return [];
  const kinds = { I: "发明专利", A: "发明公开", B: "发明授权", U: "实用新型", S: "外观设计" };
  return [
    search.docNumber && `公开号 ${formatPublicationNumber({ docNumber: search.docNumber })}`,
    search.applicant && `申请人 ${search.applicant}`,
    search.kind && kinds[search.kind],
    (search.appDateFrom || search.appDateTo) && `申请日 ${search.appDateFrom || "不限"} 至 ${search.appDateTo || "不限"}`,
    (search.dateFrom || search.dateTo) && `公开日 ${search.dateFrom || "不限"} 至 ${search.dateTo || "不限"}`,
  ].filter((value): value is string => Boolean(value));
}
