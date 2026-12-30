import { parsePatentFormula, type PatentFormulaNode } from "./formula";
import {
  buildIpcFormula,
  normalizeKeywordGroups,
  type KeywordRelationGroup,
} from "./formula-builder";
import { scopedTerm } from "./keyword-scopes";

/** 关键词框只接受文本词项与布尔关系；分类号、申请人等仍使用各自筛选项。 */
export function parseKeywordExpression(expression: string) {
  if (!expression.trim() || expression.length > 1800)
    throw new Error("关键词表达式需为 1 至 1800 字");
  const tree = parsePatentFormula(`TIAB=(${expression})`);
  const positive = new Set<string>();
  const negative = new Set<string>();
  function visit(node: PatentFormulaNode, negated = false) {
    if (node.type === "term") {
      if (
        node.field !== "TIAB" ||
        !node.value.trim() ||
        /[*%_\\]/.test(node.value)
      )
        throw new Error(
          "关键词表达式仅支持文本词、AND、OR、NOT 和括号，不支持字段限定或通配符",
        );
      if (node.value.length > 100) throw new Error("每个关键词最多 100 字");
      (negated ? negative : positive).add(node.value);
    } else if (node.type === "not") visit(node.child, !negated);
    else {
      visit(node.left, negated);
      visit(node.right, negated);
    }
  }
  visit(tree);
  if (positive.size > 15 || negative.size > 15)
    throw new Error("正向关键词和排除关键词分别最多 15 个");
  return { tree, keywords: [...positive], excludedKeywords: [...negative] };
}

export const hasKeywordOperators = (text: string) =>
  /\b(?:AND|OR|NOT)\b|[()"=]/i.test(text);

/** 转为可限定字段的检索式，保留原有关键词框对否定词的标题及摘要范围。 */
export function keywordFieldFormula(strategy: {
  keywords: string[]; keywordGroups?: KeywordRelationGroup[]; keywordExpression?: string; ipcCodes: string[];
}) {
  function render(node: PatentFormulaNode, negative = false): string {
    if (node.type === "term") return scopedTerm(node.value, negative ? ["TI", "AB"] : []);
    if (node.type === "not") return "NOT " + render(node.child, !negative);
    return "(" + render(node.left, negative) + (node.type === "and" ? " AND " : " OR ") + render(node.right, negative) + ")";
  }
  const text = strategy.keywordExpression
    ? render(parseKeywordExpression(strategy.keywordExpression).tree)
    : normalizeKeywordGroups(strategy.keywords, strategy.keywordGroups).map(group => {
        const words = group.keywords.map(word => scopedTerm(word, []));
        return words.length > 1 ? "(" + words.join(" OR ") + ")" : words[0];
      }).join(" AND ");
  if (!text) return "";
  const ipc = buildIpcFormula(strategy.ipcCodes);
  return ipc ? "(" + text + ") AND " + ipc : text;
}

/** PostgreSQL 降级也保留括号和 NOT 的原始层级，空字段不影响否定条件。 */
export function compileKeywordExpressionSql(
  expression: string,
  values: unknown[],
) {
  function compile(node: PatentFormulaNode): string {
    if (node.type === "term") {
      values.push(`%${node.value.replace(/[\\%_]/g, "\\$&")}%`);
      const parameter = `$${values.length}`;
      return `(COALESCE(p.title::text, '') ILIKE ${parameter} OR COALESCE(p.abstract::text, '') ILIKE ${parameter})`;
    }
    if (node.type === "not") return `(NOT ${compile(node.child)})`;
    return `(${compile(node.left)} ${node.type.toUpperCase()} ${compile(node.right)})`;
  }
  return compile(parseKeywordExpression(expression).tree);
}

export function formatKeywordExpression(strategy: {
  keywords?: string[];
  keywordGroups?: KeywordRelationGroup[];
  keywordExpression?: string;
  excludedKeywords?: string[];
}) {
  const quote = (term: string) =>
    /[\s()"=、,，;；]|\b(?:AND|OR|NOT)\b/i.test(term)
      ? `"${term.replace(/"/g, "")}"`
      : term;
  const positive =
    strategy.keywordExpression ||
    normalizeKeywordGroups(strategy.keywords || [], strategy.keywordGroups)
      .map((group) =>
        group.keywords.length > 1
          ? `(${group.keywords.map(quote).join(" OR ")})`
          : quote(group.keywords[0]),
      )
      .join(" AND ");
  const negative = (strategy.excludedKeywords || []).map(quote);
  if (!negative.length) return positive;
  return `${positive ? `(${positive}) AND ` : ""}NOT ${negative.length > 1 ? `(${negative.join(" OR ")})` : negative[0]}`;
}
