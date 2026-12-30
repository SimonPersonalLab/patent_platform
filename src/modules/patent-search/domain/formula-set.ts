import { z } from "zod";
import { parsePatentFormula, type PatentFormulaNode } from "./formula";
import { isTextField } from "./keyword-scopes";
import { buildIpcFormula } from "./formula-builder";

export const formulaTypes = ["keywords", "keywords_ipc", "ipc"] as const;
export type FormulaType = typeof formulaTypes[number];
export const formulaTypeLabels = { keywords: "仅关键词", keywords_ipc: "关键词 + IPC", ipc: "仅 IPC" };
export const formulaModesSchema = z.array(z.enum(formulaTypes)).min(1).max(3)
  .refine(items => new Set(items).size === items.length);
function keywordTerms(node: PatentFormulaNode): boolean {
  if (node.type === "term") return isTextField(node.field);
  return node.type !== "not" && keywordTerms(node.left) && keywordTerms(node.right);
}

export const formulaSetSchema = z.object({
  modes: formulaModesSchema,
  keyword: z.string().trim().max(2000),
  ipcCodes: z.array(z.string().regex(/^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/)).max(10),
}).refine(({ modes, keyword, ipcCodes }) => {
  if (!modes.every(type => (type === "ipc" || !!keyword) && (type === "keywords" || ipcCodes.length > 0))) return false;
  if (!keyword) return true;
  try {
    if (!keywordTerms(parsePatentFormula(keyword, "FULL"))) return false;
    // 合并式可能已化简为单路，联合分支仍须能独立解析。
    if (modes.includes("keywords_ipc")) {
      const pair = parsePatentFormula(keyword + " AND " + buildIpcFormula(ipcCodes), "FULL");
      if (pair.type !== "and" || !keywordTerms(pair.left)) return false;
    }
    return true;
  } catch { return false; }
}, "请核对所选的关键词、IPC 分类号和检索式类型");
export type FormulaSet = z.infer<typeof formulaSetSchema>;

export function formulaEntries({ modes, keyword, ipcCodes }: FormulaSet) {
  const ipc = buildIpcFormula(ipcCodes);
  const formulas = { keywords: keyword, keywords_ipc: keyword + " AND " + ipc, ipc };
  return formulaTypes.filter(type => modes.includes(type)).map(type => ({ type, formula: formulas[type] }));
}

// 全部结果的并集可以化简。三种原式单独保留，供服务端标注实际命中的分支。
export function unionFormula(set: FormulaSet) {
  const { modes, keyword, ipcCodes } = set;
  const ipc = buildIpcFormula(ipcCodes);
  if (modes.includes("keywords")) return modes.includes("ipc") ? keyword + " OR " + ipc : keyword;
  return modes.includes("ipc") ? ipc : keyword + " AND " + ipc;
}

// 只有条件在每个正向分支都必选时才标为联合检索。排除分类号不算 IPC 命中。
export function formulaMethod(formula: string): FormulaType | "formula" {
  const text = 1, ipc = 2, other = 4;
  function fields(node: PatentFormulaNode, negative = false): number {
    if (node.type === "not") return fields(node.child, !negative);
    if (node.type === "term") {
      if (negative) return 0;
      if (node.field === "IPC") return ipc;
      return ["PN", "PA", "CPC"].includes(node.field) ? other : text;
    }
    const a = fields(node.left, negative), b = fields(node.right, negative);
    if ((node.type === "and") !== negative) return a | b;
    return a === b ? a : other;
  }
  try {
    const required = fields(parsePatentFormula(formula));
    if (required === (text | ipc)) return "keywords_ipc";
    if (required === text) return "keywords";
    if (required === ipc) return "ipc";
  } catch { /* 未能还原字段的旧式保留为整式 */ }
  return "formula";
}

// 全部特征使用单独的并集计数，同一篇专利跨特征命中只算一次。
export function formulaCountKey(type: FormulaType, route: string, both: boolean) {
  return (both ? "paired:" : "type:") + (route || "all") + ":" + type;
}
