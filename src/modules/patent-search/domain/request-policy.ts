import { parsePatentNumber } from "../../patents/domain/patent-number";

/** 仅号码的请求不扩展关键词或 IPC，也不把号码当作申请年份。 */
export function publicationNumberOnlySearchRequest(request: string) {
  const number = request
    .trim()
    .replace(
      /^(?:(?:请|帮我|检索|查找|查询|搜索|查看|专利|公开号|公告号|文献号|为|是|：|:)\s*)+/,
      "",
    )
    .replace(/(?:的?专利)?[。！？!?]*$/, "");
  return parsePatentNumber(number)?.normalized;
}

type SearchDateBounds = {
  dateFrom?: string;
  dateTo?: string;
  appDateFrom?: string;
  appDateTo?: string;
};

function dateBoundsForRequest(
  request: string,
  bounds: SearchDateBounds,
): SearchDateBounds {
  return /申请(?:日|日期|时间)|申请[^人]{0,5}\d{4}年|\d{4}年.{0,8}申请/.test(
    request,
  )
    ? { appDateFrom: bounds.dateFrom, appDateTo: bounds.dateTo }
    : bounds;
}

/** 只识别完整的纯年份筛选请求，不从包含技术主题的需求里删除关键词。 */
export function dateOnlySearchRequest(
  request: string,
): SearchDateBounds | null {
  const text = request.replace(/\s/g, "");
  const match = text.match(
    /(\d{4})年?(以前|之前|前|及以前|及之前|以后|之后|后)?/,
  );
  if (!match) return null;
  const rest = text
    .replace(match[0], "")
    .replace(
      /请|帮我|检索|查找|查询|搜索|需要|想要|我要|我想|所有|全部|公开|申请|公告|日期|时间|日|截止|截至|的|专利|文献|[，。！？,.!?]/g,
      "",
    );
  if (rest) return null;
  const year = Number(match[1]);
  if (year < 2 || year > 9998) return null;
  const relation = match[2];
  if (relation === "及以前" || relation === "及之前" || /截至|截止/.test(text))
    return dateBoundsForRequest(request, { dateTo: `${year}-12-31` });
  if (/^(以前|之前|前)$/.test(relation || ""))
    return dateBoundsForRequest(request, { dateTo: `${year - 1}-12-31` });
  if (/^(以后|之后|后)$/.test(relation || ""))
    return dateBoundsForRequest(request, { dateFrom: `${year + 1}-01-01` });
  return dateBoundsForRequest(request, {
    dateFrom: `${year}-01-01`,
    dateTo: `${year}-12-31`,
  });
}

/** 从带技术主题的需求中读取明确的年份边界，不让模型补出未指定的起始年。 */
export function explicitSearchYearBounds(request: string) {
  // 两类日期同时指定时由结构化参数分别表达，不能用单个年份覆盖另一个日期范围。
  if (/申请/.test(request) && /公开|公告/.test(request)) return null;
  const range = request.match(/(?<!\d)(\d{4})年?(?:至|到|—|～|~)(\d{4})年/);
  if (range)
    return dateBoundsForRequest(request, {
      dateFrom: `${range[1]}-01-01`,
      dateTo: `${range[2]}-12-31`,
    });
  const match = request.match(
    /(?<!\d)\d{4}年(?:及以前|及之前|以前|之前|以后|之后|前|后)?/,
  );
  if (
    !match ||
    /^\d{1,2}月/.test(request.slice(match.index! + match[0].length))
  )
    return null;
  const bounds = dateOnlySearchRequest(match[0]);
  return bounds ? dateBoundsForRequest(request, bounds) : null;
}
