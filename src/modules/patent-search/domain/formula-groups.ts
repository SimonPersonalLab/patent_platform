import { validateWorkbenchFormula } from "./formula";
import { getFormulaOperators, type FormulaOperator, type FormulaOperatorValue } from "./formula-operators";

type Span = { start: number; end: number };
type Removal = Span & { replacement: string };
export type FormulaTerm = Span & { text: string; quoted: boolean; removal?: Removal };
export type FormulaRow = Span & {
  content: Span;
  terms: FormulaTerm[];
  operators: FormulaOperator[];
  direct: FormulaOperator[];
  removal?: Removal;
};

export function replaceSpan(formula: string, span: Span, text: string) {
  return formula.slice(0, span.start) + text + formula.slice(span.end);
}

export function removeCondition(formula: string, removal: Removal) {
  return replaceSpan(formula, removal, removal.replacement);
}

// 用原文位置编辑，保留字段、引号、括号和未改动的空白。实际语法仍由检索服务的解析器校验。
export function readFormulaGroups(formula: string) {
  validateWorkbenchFormula(formula);
  const operators = getFormulaOperators(formula);
  const stack: number[] = [];
  const pairs = new Map<number, number>();
  for (const match of formula.matchAll(/"[^"]*"|[()]/g)) {
    if (match[0] === "(") stack.push(match.index);
    if (match[0] === ")") pairs.set(match.index, stack.pop()!);
  }

  const scopes = operators.map(op => {
    let parent = -1;
    for (const [close, open] of pairs) {
      if (open < op.start && close > op.start && open > parent) parent = open;
    }
    return parent;
  });

  function trimmed(start: number, end: number) {
    while (start < end && /\s/.test(formula[start])) start++;
    while (start < end && /\s/.test(formula[end - 1])) end--;
    return { start, end };
  }
  function unwrap(span: Span) {
    while (pairs.get(span.end - 1) === span.start) span = trimmed(span.start + 1, span.end - 1);
    return span;
  }
  function split(span: Span) {
    const joins = operators.filter((op, i) =>
      op.start >= span.start && op.end <= span.end && scopes[i] < span.start);
    const parts = [...joins.map(op => op.start), span.end].map((end, i) =>
      trimmed(i ? joins[i - 1].end : span.start, end));
    return { joins, parts };
  }
  function removal(parts: Span[], joins: FormulaOperator[], index: number): Removal | undefined {
    if (!joins.length) return;
    if (index) return { start: parts[index - 1].end, end: parts[index].end, replacement: "" };
    // 删除首项时，后一个条件如为排除项，保留它的否定含义。
    return { start: parts[0].start, end: parts[1].start, replacement: joins[0].value.endsWith(" NOT") ? "NOT " : "" };
  }
  function termsOf(span: Span, remove?: Removal): FormulaTerm[] {
    const { joins, parts } = split(span);
    if (joins.length) return parts.flatMap((part, i) => termsOf(part, removal(parts, joins, i)));
    const open = pairs.get(span.end - 1);
    if (open !== undefined) return termsOf(trimmed(open + 1, span.end - 1), remove);
    // 字段名和一元 NOT 保留在词项之外，编辑时不会变成关键词的一部分。
    const match = /"([^"]+)"$|[^\s"=()]+$/.exec(formula.slice(span.start, span.end));
    if (!match) throw new Error("请检查关键词和括号");
    return [{ start: span.start + match.index, end: span.end, text: match[1] ?? match[0], quoted: match[1] !== undefined, removal: remove }];
  }

  const root = unwrap(trimmed(0, formula.length));
  const { joins, parts } = split(root);
  // 生成的每条特征检索式有独立外括号。手写的混合式保留在同一行，避免暗示不存在的优先级。
  const grouped = joins.length > 0 && parts.every(part => pairs.get(part.end - 1) === part.start);
  const rows: FormulaRow[] = (grouped ? parts : [root]).map((part, i) => {
    const content = unwrap(part);
    return {
      ...part, content, terms: termsOf(content),
      operators: operators.filter(op => op.start >= content.start && op.end <= content.end),
      direct: split(content).joins, removal: grouped ? removal(parts, joins, i) : undefined,
    };
  });
  return { root, rows, joins: grouped ? joins : [] };
}

export function changeRelation(formula: string, op: FormulaOperator, value: FormulaOperatorValue) {
  if (op.value === value) return formula;
  const left = /\s/.test(formula[op.start - 1]) ? "" : " ";
  const right = /\s/.test(formula[op.end]) ? "" : " ";
  return replaceSpan(formula, op, left + value + right);
}

/** 只标记明确分组后取并集的整条检索式，保留组内同义词、排除词和共同约束。 */
export function independentFormulaGroups(formula: string): string[] {
  try {
    const { rows, joins } = readFormulaGroups(formula);
    if (rows.length < 2 || !joins.every(join => join.value === "OR")) return [];
    const groups = rows.map(row => formula.slice(row.start, row.end));
    groups.forEach(validateWorkbenchFormula);
    return groups;
  } catch {
    // 老式或不完整的表达式仍交由原检索入口校验。
    return [];
  }
}

/** 只改所选层级的连接词，不把同义词组打散，也不取消已有的排除条件。 */
export function changeRelations(formula: string, operators: FormulaOperator[], value: "AND" | "OR") {
  return operators.reduceRight((text, op) =>
    changeRelation(text, op, op.value.endsWith(" NOT") ? `${value} NOT` : value), formula);
}

export function keywordLiteral(input: string, original?: FormulaTerm) {
  const value = input.trim();
  if (!value || /["\r\n]/.test(value)) throw new Error("请输入一个不含英文双引号或换行的检索词");
  if (original && original.text === value) return original.quoted ? `"${value}"` : value;
  // 之前的裸词可能是 IPC 前缀。只有明确的字面短语和新增关键词使用引号。
  if (original && !original.quoted && !/[\s()=]|^(AND|OR|NOT)$|(?<=[\u4e00-\u9fff])(AND|OR|NOT)(?=[\u4e00-\u9fff])/i.test(value))
    return value;
  return `"${value}"`;
}

export function appendCondition(formula: string, row: FormulaRow, value: string, relation: FormulaOperatorValue) {
  const current = formula.slice(row.content.start, row.content.end);
  const nested = relation !== "OR" && row.direct.some(op => op.value.startsWith("OR"));
  return replaceSpan(formula, row.content, `${nested ? `(${current})` : current} ${relation} ${keywordLiteral(value)}`);
}

export function appendGroup(formula: string, groups: ReturnType<typeof readFormulaGroups>, value: string, relation: "AND" | "OR") {
  const current = formula.slice(groups.root.start, groups.root.end);
  const nested = !groups.joins.length || (relation === "AND" && groups.joins.some(op => op.value.startsWith("OR")));
  const base = nested ? `(${current})` : current;
  return replaceSpan(formula, groups.root, `${base} ${relation} (${keywordLiteral(value)})`);
}
