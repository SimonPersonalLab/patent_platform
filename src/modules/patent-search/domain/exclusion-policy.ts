import {
  normalizeKeywordGroups,
  type KeywordRelationGroup,
} from "./formula-builder";

/** 只提取用户明确写出的排除对象，不从“非晶硅”等材料名称猜测否定关系。 */
export function explicitSearchExclusions(request: string): string[] {
  const words = new Set<string>();
  const pattern =
    /(排除|剔除|过滤掉|不包含|不包括|不涉及|不考虑|不要(?:包含|包括|检索)?)[：:\s]*((?:(?![，,][^，,。；;！？!?\n]*(?:排除|剔除|过滤掉|不包含|不包括|不涉及|不考虑|不要))[^。；;！？!?\n])+)/g;
  for (const match of request.matchAll(pattern)) {
    const prefix = request.slice(Math.max(0, match.index! - 12), match.index);
    if (
      (match[1] === "排除" && /^法/.test(match[2])) ||
      /(?:用于|通过|采用|实现|一种|能够|可以|用来|旨在|如何|以便)$/.test(prefix) ||
      /(?:并非|并不|不|不要|无需|不用|不必|不需要)(?:再|额外)?$/.test(prefix) ||
      (match[1].startsWith("不要") && /^(?:排除|剔除|过滤)/.test(match[2]))
    )
      continue;
    const clause = match[2].split(
      /[，,]\s*(?=但|并|且|同时|另外|仅|只|申请|公开|日期|类型|IPC|申请人|保留|包含|需要|要求)/i,
    )[0];
    for (const part of clause.split(/[、，,]|以及|或者|和|或|及/)) {
      const term = part
        .trim()
        .replace(/^(?:所有|任何|使用|采用|涉及)\s*/, "")
        .replace(/(?:相关的?|有关的?|的)?(?:专利|文献|方案|结果|内容)$/, "")
        .trim()
        .replace(/^[“"「『]+|[”"」』]+$/g, "")
        .trim();
      // 日期、类型、申请人等应由专用字段处理，不能变成全文排除词。
      if (
        !term ||
        term.length > 100 ||
        /^(?:\d{4}|申请人|公开号|IPC|分类|申请日|公开日|发明|实用新型|外观设计|扩展|扩大|添加|补充|修改|生成|推荐|调整|继承|更改)/i.test(
          term,
        )
      )
        continue;
      words.add(term);
    }
  }
  return [...words];
}

type Strategy = {
  keywords: string[];
  keywordGroups?: KeywordRelationGroup[];
  excludedKeywords?: string[];
  keywordExpression?: string;
};

/** 生成确认条件前强制落实原文排除要求；不用于覆盖用户确认时的手动修改。 */
export function enforceSearchExclusions<T extends Strategy>(
  strategy: T,
  request: string,
): T {
  const explicit = explicitSearchExclusions(request);
  const rescinded = /(?:并非|并不|不要|无需|不用|不必|不需要|不)(?:再|额外)?(?:排除|剔除|过滤掉)/.test(request);
  if (!explicit.length && !rescinded) return strategy;
  const excluded = explicit.map((term) => term.toLocaleLowerCase());
  const proposedExclusions = new Set((strategy.excludedKeywords || []).map(term => term.toLocaleLowerCase()));
  const exclusionsChanged = proposedExclusions.size !== excluded.length ||
    excluded.some(term => !proposedExclusions.has(term));
  const invalid = new Set(
    strategy.keywords.filter((term) => {
      const word = term.toLocaleLowerCase();
      const root = word.replace(
        /^(?:非|不包含|不包括|不涉及|不含|排除|无)/,
        "",
      );
      return (
        excluded.includes(word) ||
        /不考虑|不包含|不包括|不要排除|不是排除/.test(word) ||
        (root !== word &&
          !!root &&
          excluded.some((term) => term.startsWith(root)))
      );
    }),
  );
  const removed = new Set(invalid);
  const original = request.toLocaleLowerCase();
  // “锂离子电池 OR 非铅酸”这类组整体来自错误的否定改写。
  // 保留用户明确提及的词，删除同组中擅自加入的替代技术，避免继续缩小范围。
  for (const group of strategy.keywordGroups || [])
    if (group.keywords.some((term) => invalid.has(term)))
      for (const term of group.keywords)
        if (!original.includes(term.toLocaleLowerCase())) removed.add(term);
  const keywords = strategy.keywords.filter((term) => !removed.has(term));
  return {
    ...strategy,
    keywords,
    keywordGroups: normalizeKeywordGroups(keywords, strategy.keywordGroups),
    excludedKeywords: explicit,
    ...(removed.size || rescinded || exclusionsChanged
      ? { keywordExpression: undefined } : {}),
  };
}
