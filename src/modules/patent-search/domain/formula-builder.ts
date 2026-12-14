/** 直接输入关键词生成检索式，与按技术特征自动提取的词数上限分开。 */
export const KEYWORD_INPUT_ROUTE_ID = "keyword-input";
export const MAX_FORMULA_KEYWORDS = 20;

export type KeywordRelationGroup = {
  keywords: string[];
  operator: "AND" | "OR";
};

/** 用户从推荐区选择的扩展词与来源词共用 OR 组，其他技术条件不变。 */
export function addKeywordExpansion(
  keywords: string[],
  groups: KeywordRelationGroup[],
  source: string,
  word: string,
): KeywordRelationGroup[] {
  const normalized = normalizeKeywordGroups(keywords, groups);
  const sourceKey = source.trim().toLocaleLowerCase();
  const wordKey = word.trim().toLocaleLowerCase();
  const related = normalized.filter(group => group.keywords.some(term =>
    [sourceKey, wordKey].includes(term.toLocaleLowerCase()),
  ));
  if (!keywords.some(term => term.trim().toLocaleLowerCase() === sourceKey)) return normalized;
  const merged = related.flatMap(group => group.keywords);
  return normalizeKeywordGroups(keywords, [
    { keywords: merged, operator: "OR" },
    ...normalized.filter(group => !related.includes(group)),
  ]);
}

/** OR 组只表达可替代术语；独立概念及未分组词均分别参与 AND。 */
export function normalizeKeywordGroups(
  keywords: string[],
  groups: KeywordRelationGroup[] = [],
): KeywordRelationGroup[] {
  const selected = new Map<string, string>();
  for (const keyword of keywords) {
    const term = keyword.trim();
    if (term && !selected.has(term.toLocaleLowerCase()))
      selected.set(term.toLocaleLowerCase(), term);
  }
  const seen = new Set<string>();
  const normalized: KeywordRelationGroup[] = [];
  for (const group of groups) {
    const terms = group.keywords.flatMap((keyword) => {
      const key = keyword.trim().toLocaleLowerCase();
      if (!selected.has(key) || seen.has(key)) return [];
      seen.add(key);
      return [selected.get(key)!];
    });
    if (group.operator === "OR" && terms.length > 1)
      normalized.push({ keywords: terms, operator: "OR" });
    else
      normalized.push(...terms.map((term) => ({ keywords: [term], operator: "AND" as const })));
  }
  for (const [key, term] of selected) {
    if (!seen.has(key)) normalized.push({ keywords: [term], operator: "AND" });
  }
  return normalized;
}

export function buildPatentSearchFormula(
  keywords: string[],
  ipcCodes: string[] = [],
  groups: KeywordRelationGroup[] = [],
) {
  const normalized = normalizeKeywordGroups(keywords, groups);
  if (!normalized.length) throw new Error("请至少保留一个关键词");
  // 术语始终作为字面量，防止术语中的括号、AND 等被误当作布尔语法。
  const quote = (term: string) => `"${term.replace(/"/g, "").replace(/\s+/g, " ").trim()}"`;
  const keywordPart = `${normalized.map((group) =>
    `(${group.keywords.map(quote).join(" OR ")})`,
  ).join(" AND ")}`;
  const codes = [...new Set(ipcCodes.map((code) => code.replace(/\s+/g, "")).filter(Boolean))];
  const textPart = `(TIAB-DWPI=(${keywordPart}))`;
  if (!codes.length) return textPart;
  const classificationPart = codes.join(" OR ");
  return `${textPart}AND(IPC=(${classificationPart}))`;
}

/** 只有分类号时必须得到可解析的 IPC 词项，不能降级为全文关键词。 */
export function buildIpcFormula(ipcCodes: string[]) {
  const codes = [...new Set(ipcCodes.map(code => code.replace(/\s+/g, "").replace(/\(\d{4}\.\d{2}\)$/, "").toUpperCase()).filter(Boolean))];
  if (!codes.length) return "";
  if (codes.some(code => !/^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/.test(code))) {
    throw new Error("请检查 IPC 分类号格式");
  }
  return `(${codes.join(" OR ")})`;
}
