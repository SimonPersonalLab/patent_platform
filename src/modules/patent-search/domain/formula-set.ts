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
