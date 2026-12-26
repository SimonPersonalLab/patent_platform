/** 自动提取时排除通用词；手动添加不受此规则限制。 */
export const commonAbbreviations = new Set(["AI", "APP", "CNN", "RNN", "UI", "PC", "USB", "WIFI", "HTTP", "HTTPS", "URL", "PDF", "PNG", "JPG", "JPEG"]);

export function hasChineseAnnotation(term: string, source: string): boolean {
  if (!/^[A-Z0-9]{2,20}$/.test(term)) return false;
  return new RegExp(`(?:^|[^A-Za-z0-9])${term}\\s*[（(][^）)\\n]{0,200}[\\u4e00-\\u9fff][^）)\\n]{0,200}[）)]|[\\u4e00-\\u9fff][\\u4e00-\\u9fff\\s]{0,100}[（(]\\s*${term}\\s*[）)]|(?:^|[^A-Za-z0-9])${term}\\s*(?:[:：]|是指|指的是|即为|表示)\\s*[\\u4e00-\\u9fff]`).test(source);
}

/** 缩写须作为独立英文数字词出现在原文中，并有必要向 IPR 解释。 */
export function isSourceAbbreviation(term: string, source: string): boolean {
  if (commonAbbreviations.has(term.toUpperCase())) return false;
  if (hasChineseAnnotation(term, source)) return false;
  if (!/^(?=[A-Z0-9]*[A-Z])[A-Z0-9]{2,20}$/.test(term)) return false;
  return [...source.matchAll(/[A-Za-z0-9]+/g)].some((match) => match[0] === term);
}

/** 模型必须确认结合原文仍需工程师解释，不能把字母识别当作提取结果。 */
export function selectUnclearAbbreviations(value: unknown, source: string) {
  const keywords = value && typeof value === "object" ? (value as { keywords?: unknown }).keywords : undefined;
  if (!Array.isArray(keywords)) throw new Error("术语筛选结果格式无效");
  const seen = new Set<string>();
  return keywords.flatMap(item => {
    const term = typeof item?.term === "string" ? item.term.trim() : "";
    if (item?.needsExplanation !== true || typeof item?.reason !== "string" || !item.reason.trim() || !isSourceAbbreviation(term, source) || seen.has(term)) return [];
    seen.add(term);
    const explanation = typeof item.explanation === "string" ? item.explanation.trim() : "";
    return [{ term, explanation }];
  }).slice(0, 10);
}
