import { selectUnclearAbbreviations } from "./abbreviation";

const genericTerms = new Set([
  "本发明", "本申请", "本实用新型", "技术方案", "技术领域", "背景技术", "有益效果",
  "具体实施方式", "实施例", "关键术语", "系统", "方法", "模块", "装置", "设备",
  "数据", "参数", "步骤", "单元", "算法", "模型", "处理", "控制",
]);

/** 中文及中英混合的技术名称须能在原稿中逐字定位，不能截取型号的一部分。 */
export function isSourceTechnicalTerm(term: string, source: string): boolean {
  if (
    term.length < 2 || term.length > 60 || genericTerms.has(term) ||
    !/\p{Script=Han}/u.test(term) ||
    !/^[\p{L}\p{N}][\p{L}\p{N} +./_·-]*[\p{L}\p{N}]$/u.test(term)
  ) return false;
  for (let start = source.indexOf(term); start >= 0; start = source.indexOf(term, start + 1)) {
    if (/^[a-z\d]/i.test(term) && /[a-z\d]/i.test(source.charAt(start - 1))) continue;
    if (/[a-z\d]$/i.test(term) && /[a-z\d]/i.test(source.charAt(start + term.length))) continue;
    return true;
  }
  return false;
}

/** 仅保留原文术语的参考释义，缩写的疑点说明不作为释义。 */
export function selectTechnicalTerms(value: unknown, source: string) {
  const items = value && typeof value === "object" ? (value as { keywords?: unknown }).keywords : undefined;
  if (!Array.isArray(items) || items.length > 30) throw new Error("术语筛选结果格式无效");
  const abbreviations = new Map(selectUnclearAbbreviations(value, source).map(item => [item.term, item.explanation]));
  const terms = new Map<string, { term: string; explanation: string }>();
  for (const item of items) {
    const term = typeof item?.term === "string" ? item.term.trim() : "";
    if (!abbreviations.has(term) && !isSourceTechnicalTerm(term, source)) continue;
    const key = term.toUpperCase();
    const explanation = abbreviations.get(term) ??
      (typeof item.explanation === "string" ? item.explanation.trim() : "");
    const previous = terms.get(key);
    if (previous) {
      if (!previous.explanation) previous.explanation = explanation;
    } else if (terms.size < 10) {
      terms.set(key, { term, explanation });
    }
  }
  return [...terms.values()];
}
