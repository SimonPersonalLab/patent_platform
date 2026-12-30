import { z } from "zod";
import { parsePatentFormula, type PatentFormulaNode } from "../domain/formula";

export const searchModes = { formula: "检索式检索", semantic: "语义检索", hybrid: "混合检索" } as const;
export const ipcPolicies = { strict: "严格限定", prefer: "优先匹配", off: "不限定" } as const;

export const explorationSchema = z.object({
  mode: z.enum(["formula", "semantic", "hybrid"]),
  semanticText: z.string().max(120000),
  // 修改原式时仅保留特征描述和组合关系，所有硬约束取自本轮检索式。
  retainFeatures: z.boolean().optional(),
  solutionText: z.string().max(120000).optional(),
  includeSolution: z.boolean().optional(),
  // 兼容旧轮次。新查询按相关性扩展，不沿用历史的候选数。
  topK: z.union([z.literal(50), z.literal(100), z.literal(200), z.literal(500)]).optional(),
  ipcPolicy: z.enum(["strict", "prefer", "off"]),
  ipc: z.string().max(500),
}).strict();
export type Exploration = z.infer<typeof explorationSchema>;
export function initialExploration(semanticText = ""): Exploration {
  return { mode: semanticText ? "hybrid" : "formula", semanticText, ipcPolicy: "strict", ipc: "" };
}

export function scopeCodes(ipc: string) {
  return [...new Set(ipc.toUpperCase().replace(/([A-HY]\d{2}[A-Z])\s+(?=\d)/g, "$1").split(/[\s,，;；、]+/).filter(Boolean))];
}

// 只提取可独立前置过滤的单一 IPC 或 IPC 并集。交叉嵌套条件在文本索引按原树校验。
export function ipcUnion(node: PatentFormulaNode): string[] {
  if (node.type === "term" && node.field === "IPC" && !node.value.includes("*")) return [node.value];
  if (node.type !== "or") return [];
  const left = ipcUnion(node.left), right = ipcUnion(node.right);
  return left.length && right.length ? [...left, ...right] : [];
}
export function formulaIpc(formula: string) {
  try { return ipcUnion(parsePatentFormula(formula)); } catch { return []; }
}

export const resultPageSchema = z.object({
  layer: z.enum(["main", "expanded", "all"]).optional(),
  cursor: z.tuple([z.number(), z.string().max(128)]).optional(),
  against: z.string().uuid().optional(),
  filter: z.string().max(2000).optional(),
  routes: z.array(z.string().max(256)).max(512).optional(),
  channel: z.enum(["all", "keyword", "semantic", "both", "extra"]).optional(),
}).strict();
export type ResultPage = z.infer<typeof resultPageSchema>;
export const passageSchema = z.object({
  section: z.enum(["claim", "description", "background", "partial"]),
  location: z.string().max(80),
  excerpt: z.string().max(220),
  terms: z.array(z.string().max(80)).max(10),
});
export type Passage = z.infer<typeof passageSchema>;

// 只保存有界的证据及排序依据。翻页沿用同一轮快照，不重复调用模型或正文库。
export const reviewSchema = z.object({
  checked: z.number().int().min(0).max(100),
  unavailable: z.boolean().optional(),
  passages: z.array(passageSchema.extend({ id: z.string().max(128), version: z.string().max(128) })).max(100),
});
export type Review = z.infer<typeof reviewSchema>;

export const explorationSnapshotSchema = z.object({
  ranking: z.literal(2).optional(),
  review: reviewSchema.optional(),
  layers: z.object({ main: z.number().int().nonnegative(), expanded: z.number().int().nonnegative() }).optional(),
  vectors: z.array(z.object({ id: z.string(), version: z.string(), unit: z.number().int().nonnegative().optional() })).max(20000),
  counts: z.record(z.object({ keyword: z.number(), semantic: z.number(), both: z.number() })).optional(),
  formulaCounts: z.record(z.number().int().nonnegative()).optional(),
  partial: z.boolean().optional(),
  status: z.string(),
  keyword: z.number().int().nonnegative(),
  semantic: z.number().int().nonnegative(),
  both: z.number().int().nonnegative(),
  overlap: z.number().int().nonnegative().optional(),
  next: resultPageSchema.shape.cursor,
});
export type ExplorationSnapshot = z.infer<typeof explorationSnapshotSchema>;
