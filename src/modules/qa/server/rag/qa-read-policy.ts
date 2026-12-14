export type QaPatentReadMode = "summary" | "claims" | "description" | "all";

function positiveRequest(question: string) {
  return question.replace(
    /(?:不需要|无需|不要|不必|不用)(?:再|去)?(?:读取|获取|查看|分析)?(?:正文|说明书|权利要求)/g,
    "",
  );
}

export function requestsPatentMetadataOnly(question: string) {
  const positive = positiveRequest(question);
  if (/正文|权利要求|说明书/.test(positive)) return false;
  return (
    /(?:只|仅)(?:需|要|需要|查看|读取|提供|返回|列出|展示|显示|看|获取|检索|查询|介绍|给出)*[^。！？\n]{0,12}(?:标题|摘要|基本信息|公开号|专利号|名称|列表)/.test(
      question,
    ) ||
    /(?:不要|无需|不必|不需要)(?:再|去)?(?:读取|获取|查看|分析)?正文/.test(
      question,
    )
  );
}

/** 按用户要求选取证据范围，明确的章节/摘要要求优先于泛泛的“详细/比较”。 */
export function getQaPatentReadMode(
  question: string,
  history: Array<{ role: string; content: string }> = [],
): QaPatentReadMode {
  const continuation =
    /^(?:继续(?:获取|读取|介绍)?|接着|下一段|下一页|往下读|再读)[。！!\s]*$/;
  if (continuation.test(question.trim())) {
    const previous = [...history]
      .reverse()
      .find(
        (message) =>
          message.role === "user" && !continuation.test(message.content.trim()),
      );
    if (previous) return getQaPatentReadMode(previous.content);
  }
  if (requestsPatentMetadataOnly(question)) return "summary";
  const positive = positiveRequest(question);
  const claims = /权利要求|保护范围/.test(positive);
  const description = /说明书|正文|实施例|实施方式/.test(positive);
  if (
    !claims &&
    !description &&
    /摘要|标题|基本信息|公开号/.test(positive) &&
    !/技术方案|工作原理/.test(positive)
  )
    return "summary";
  if (claims && !description) return "claims";
  if (claims && description) return "all";
  if (/说明书/.test(positive) && !claims) return "description";
  if (
    description ||
    /详细|深入|具体|比较|对比|分析|评估|评价|解读|技术方案|工作原理|技术细节|如何实现|怎么实现|如何工作|创新性/.test(
      positive,
    )
  )
    return "all";
  return "summary";
}
