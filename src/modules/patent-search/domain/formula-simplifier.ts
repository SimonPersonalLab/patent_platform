import { parsePatentFormula, validateWorkbenchFormula, type PatentFormulaNode } from "./formula";

type Operator = "and" | "or";
type Term = Extract<PatentFormulaNode, { type: "term" }>;
type Keys = { key: string; inverse: string };
type Expr = Keys & (
  | { type: "term"; term: Term; negative: boolean }
  | { type: Operator; parts: Expr[] }
);
type Value = Expr | boolean;
const dual = (op: Operator) => op === "and" ? "or" : "and";

// 排序仅用于判断交换律下的相等性，展示仍按用户输入的顺序。
// 词项的字段和原文共同决定身份，不根据同义词、大小写或分类号前缀推断等价。
function key(op: Operator, parts: Expr[], inverted = false) {
  return op + "(" + parts.map(item => inverted ? item.inverse : item.key).sort().join(",") + ")";
}

function reduce(op: Operator, values: Value[]): Value {
  const inner = dual(op);
  const identity = op === "and";
  const unique = new Map<string, Expr>();
  for (const value of values) {
    if (typeof value === "boolean") {
      if (value !== identity) return value;
      continue;
    }
    for (const item of value.type === op ? value.parts : [value]) {
      if (unique.has(item.inverse)) return !identity;
      if (!unique.has(item.key)) unique.set(item.key, item);
    }
  }
  const parts = [...unique.values()];
  if (!parts.length) return identity;
  if (parts.length === 1) return parts[0];

  // A ∨ (A ∧ B) = A，(A ∧ B) ∨ (B ∧ A ∧ C) = A ∧ B。对偶式同理。
  const factors = parts.map(part => part.type === inner ? part.parts : [part]);
  const sets = factors.map(group => new Set(group.map(item => item.key)));
  const keep = factors.map((group, i) => !factors.some(other =>
    other.length < group.length && other.every(item => sets[i].has(item.key))));
  if (keep.includes(false)) return reduce(op, parts.filter((_, i) => keep[i]));

  // A ∨ (¬A ∧ B) = A ∨ B。每次递归都严格减少词项，不展开成指数规模的析取范式。
  for (const [i, group] of factors.entries()) {
    if (group.length === 1) continue;
    const rest = group.filter(item => !unique.has(item.inverse));
    if (rest.length !== group.length) {
      const next: Value[] = [...parts];
      next[i] = reduce(inner, rest);
      return reduce(op, next);
    }
  }

  // 只提取含有共同因子的分支，允许其余分支保持独立。
  const occurrences = new Map<string, number>();
  let common: Expr | undefined;
  let best = 1;
  for (const group of factors) {
    if (group.length === 1) continue;
    for (const factor of group) {
      const count = (occurrences.get(factor.key) || 0) + 1;
      occurrences.set(factor.key, count);
      if (count > best) { common = factor; best = count; }
    }
  }
  if (common) {
    const shared = common.key;
    const selected = factors.filter((_, i) => sets[i].has(shared));
    const remainders = selected.map(group => reduce(inner, group.filter(item => item.key !== shared)));
    const factored = reduce(inner, [common, reduce(op, remainders)]);
    const first = sets.findIndex(set => set.has(shared));
    const result: Value[] = [];
    parts.forEach((part, i) => {
      if (i === first) result.push(factored);
      else if (!sets[i].has(shared)) result.push(part);
    });
    return reduce(op, result);
  }
  return { type: op, parts, key: key(op, parts), inverse: key(inner, parts, true) };
}

function normalize(node: PatentFormulaNode, negative = false): Value {
  if (node.type === "not") return normalize(node.child, !negative);
  if (node.type === "term") {
    const id = JSON.stringify([node.field, node.value]);
    return { type: "term", term: node, negative, key: negative ? "!" + id : id, inverse: negative ? id : "!" + id };
  }
  // 先收集同一层的所有项，避免受原解析器左结合顺序影响。否定按德摩根律下推。
  const values: Value[] = [];
  function collect(child: PatentFormulaNode) {
    if ((child.type === "and" || child.type === "or") && child.type === node.type) {
      collect(child.left);
      collect(child.right);
      return;
    }
    values.push(normalize(child, negative));
  }
  collect(node);
  return reduce(negative ? dual(node.type) : node.type, values);
}

function render(node: Expr, quote: boolean, parent?: Operator): string {
  if (node.type === "term") {
    const { field, value } = node.term;
    const ipc = /^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/i.test(value);
    const prefix = node.negative ? "NOT " : "";
    if (field === "IPC" && ipc) return prefix + value;
    // 化简成单独的数字短语时仍按关键词查找，不能触发工作台的公开号识别。
    const literal = quote || ipc || /[\s"()=]|\d{7}/.test(value) ? '"' + value + '"' : value;
    return prefix + (field === "FULL" ? "" : field + "=") + literal;
  }
  // 合并整组否定，避免提取公因子后出现很长的 NOT 列表。
  if (node.parts.every((item): item is Extract<Expr, { type: "term" }> => item.type === "term" && item.negative)) {
    const positive = node.parts.map(item => render({ ...item, negative: false }, quote));
    return "NOT (" + positive.join(node.type === "and" ? " OR " : " AND ") + ")";
  }
  const text = node.parts.map(item => render(item, quote, node.type)).join(node.type === "and" ? " AND " : " OR ");
  return parent && parent !== node.type ? "(" + text + ")" : text;
}

function terms(node: PatentFormulaNode): number {
  if (node.type === "term") return 1;
  return node.type === "not" ? terms(node.child) : terms(node.left) + terms(node.right);
}

/** 只缩短可执行的检索式。恒真、恒假或缺少正向条件时保留原式，避免用空式代替。 */
export function simplifyPatentFormula(formula: string): string {
  return simplify(formula, false);
}

// 生成页的展示与跳转允许只去掉多余括号。手写检索式保留原输入和分组位置。
export function compactFeatureFormula(formula: string): string {
  return simplify(formula, true);
}

function simplify(formula: string, compact: boolean): string {
  if (!formula) return formula;
  try {
    validateWorkbenchFormula(formula);
    const tree = parsePatentFormula(formula, "FULL");
    const result = normalize(tree);
    if (typeof result === "boolean") return formula;
    const simplified = render(result, formula.includes('"'));
    if (simplified === formula || simplified.length > formula.length) return formula;
    const check = parsePatentFormula(simplified, "FULL");
    const notCount = (text: string) => text.replace(/"[^"]*"/g, "").match(/\bNOT\b/gi)?.length ?? 0;
    if ((!compact || simplified.length === formula.length) && terms(check) >= terms(tree) && notCount(simplified) >= notCount(formula)) return formula;
    validateWorkbenchFormula(simplified);
    return simplified;
  } catch {
    // 草稿和超限输入继续由原有校验器提供错误信息。
    return formula;
  }
}
