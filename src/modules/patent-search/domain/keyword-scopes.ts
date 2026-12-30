import { parsePatentFormula, validateWorkbenchFormula, type PatentFormulaNode } from "./formula";
import { readFormulaGroups, replaceSpan } from "./formula-groups";

export const textFieldCodes = ["TI", "AB", "CL", "DESC"] as const;
export type TextFieldCode = (typeof textFieldCodes)[number];
export type KeywordScope = { keyword: string; fields: TextFieldCode[] };
export const fieldNames = { TI: "标题", AB: "摘要", CL: "权利要求书", DESC: "说明书" };

function orderedFields(fields: readonly TextFieldCode[]) {
  const ordered = textFieldCodes.filter(code => fields.includes(code));
  return ordered.length === textFieldCodes.length ? [] : ordered;
}

// 未指定范围表示全文。始终按同一顺序输出，勾选顺序不改变检索式。
export function scopeFor(scopes: KeywordScope[] | undefined, keyword: string) {
  const found = scopes?.find(item => item.keyword.toLowerCase() === keyword.toLowerCase());
  return found ? orderedFields(found.fields) : [];
}

export function scopedTerm(keyword: string, selection: readonly TextFieldCode[]) {
  if (/["\r\n]/.test(keyword)) throw new Error("关键词不能包含英文双引号或换行");
  const word = '"' + keyword + '"';
  const fields = orderedFields(selection);
  if (!fields.length) return word;
  const codes: string[] = fields.includes("TI") && fields.includes("AB")
    ? ["TIAB", ...fields.filter(code => code !== "TI" && code !== "AB")] : [...fields];
  const terms = codes.map(code => code + "=" + word);
  return terms.length === 1 ? terms[0] : "(" + terms.join(" OR ") + ")";
}

export function isTextField(field: string) {
  return field === "FULL" || field === "TIAB" || textFieldCodes.some(code => code === field);
}

export function formulaScopes(tree: PatentFormulaNode) {
  const rows = new Map<string, KeywordScope>();
  function visit(node: PatentFormulaNode) {
    if (node.type === "not") return visit(node.child);
    if (node.type !== "term") { visit(node.left); visit(node.right); return; }
    if (!isTextField(node.field)) return;
    const id = node.value.toLowerCase();
    const row = rows.get(id) || { keyword: node.value, fields: [] as TextFieldCode[] };
    for (const code of textFieldCodes) {
      if (node.field === "FULL" || code === node.field || (node.field === "TIAB" && (code === "TI" || code === "AB")))
        if (!row.fields.includes(code)) row.fields.push(code);
    }
    rows.set(id, row);
  }
  visit(tree);
  return Array.from(rows.values(), ({ keyword, fields }) => ({ keyword, fields: orderedFields(fields) }));
}

export function formulaFieldRows(formula: string) {
  if (!formula.trim()) return [];
  try { return formulaScopes(parsePatentFormula(formula, "FULL")); }
  catch { return []; }
}

/** 只修改范围发生变化的词，保留手动检索式中其他词的局部限定及否定关系。 */
export function updateFormulaScopes(formula: string, scopes: KeywordScope[]) {
  const tree = parsePatentFormula(formula, "FULL");
  const before = formulaScopes(tree);
  const changed = new Set(before.filter(row => row.fields.join() !== scopeFor(scopes, row.keyword).join())
    .map(row => row.keyword.toLowerCase()));
  if (!changed.size) return formula;
  function render(node: PatentFormulaNode, parent = ""): string {
    if (node.type === "term") {
      if (isTextField(node.field) && changed.has(node.value.toLowerCase()))
        return scopedTerm(node.value, scopeFor(scopes, node.value));
      const word = scopedTerm(node.value, []);
      if (node.field === "FULL") return word;
      if (node.field === "IPC" && /^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/i.test(node.value)) return node.value;
      return node.field + "=" + word;
    }
    if (node.type === "not") return "NOT " + render(node.child, "not");
    const left = render(node.left, node.type), right = render(node.right, node.type);
    if (left === right && node.type === "or") return left;
    const text = left + (node.type === "and" ? " AND " : " OR ") + right;
    return parent && parent !== node.type ? "(" + text + ")" : text;
  }
  // 工作台用每组的外括号标识特征来源。分组内编辑不能合并相邻的独立特征。
  const { rows } = readFormulaGroups(formula);
  const result = rows.length === 1 ? render(tree) : rows.reduceRight((text, row) => {
    const group = parsePatentFormula(formula.slice(row.start, row.end), "FULL");
    if (!formulaScopes(group).some(item => changed.has(item.keyword.toLowerCase()))) return text;
    return replaceSpan(text, row, "(" + render(group) + ")");
  }, formula);
  validateWorkbenchFormula(result);
  return result;
}
