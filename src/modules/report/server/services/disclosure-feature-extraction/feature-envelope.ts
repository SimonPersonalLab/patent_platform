import { z } from "zod";

/** 兼容曾使用的 featureTier/parentId；数值序号始终按项目的 1 起始约定。 */
function adaptEnvelope(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.features)) return value;
  const records = root.features.map(item => item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : undefined);
  const counts = new Map<string, number>();
  for (const record of records) if (typeof record?.id === "string") counts.set(record.id, (counts.get(record.id) || 0) + 1);
  const ids = new Map(records.flatMap((record, index) => typeof record?.id === "string" && counts.get(record.id) === 1 ? [[record.id, index + 1] as const] : []));
  const features = records.map((record, index) => {
    if (!record) return root.features instanceof Array ? root.features[index] : undefined;
    const hierarchyLevel = record.hierarchyLevel ?? record.featureTier;
    // 明确的父级 ID 优先；不存在或重复的 ID 不能猜测为数值索引。
    const parentIndex = typeof record.parentId === "string" ? ids.get(record.parentId) ?? 0 : hierarchyLevel === "L1" ? undefined : record.parentIndex;
    return { ...record, hierarchyLevel, parentIndex };
  });
  const indexOf = (reference: unknown) => typeof reference === "string" && ids.has(reference) ? ids.get(reference) : reference;
  const relations = Array.isArray(root.relations) ? root.relations.map(relation => relation && typeof relation === "object" && !Array.isArray(relation) ? { ...relation, from: indexOf(relation.from), to: indexOf(relation.to) } : relation) : root.relations;
  const alternatives = Array.isArray(root.alternatives) ? root.alternatives.map(branch => Array.isArray(branch) ? branch.map(indexOf) : branch) : root.alternatives;
  return { ...root, features, relations, alternatives };
}

// 模型看到的 JSON Schema 明确要求 text；单项不合格时保留其位置供后续剔除和编号重映射。
const featureItem = z.object({ text: z.string(), hierarchyLevel: z.unknown().optional(), unitIds: z.unknown().optional(), parentIndex: z.unknown().optional(), references: z.unknown().optional() }).passthrough().catch({ text: "" });
export const featureEnvelope = z.preprocess(adaptEnvelope, z.object({
  features: z.array(featureItem).min(1), groups: z.unknown().optional(), relations: z.unknown().optional(), alternatives: z.unknown().optional(),
}));

// 新提取只允许一级；历史报告的通用契约和树形阅读继续兼容。
export const primaryFeatureEnvelope = z.preprocess(adaptEnvelope, z.object({
  features: z.array(z.object({ text: z.string(), hierarchyLevel: z.literal("L1").default("L1"),
    unitIds: z.unknown().optional(), references: z.unknown().optional() }).passthrough()).min(1),
  groups: z.unknown().optional(), relations: z.unknown().optional(), alternatives: z.unknown().optional(),
}));

/** 不包含交底书正文、模型正文或字段值，只描述结构失败的阶段与类型。 */
export function featureOutputFailureReason(error: unknown) {
  const structured = error as { detail?: string };
  if (structured?.detail === "truncated_answer") return "模型输出被截断，未取得完整JSON";
  if (structured?.detail === "empty_answer") return "模型未返回最终JSON正文";
  if (structured?.detail === "invalid_json") return "模型返回的正文不是合法JSON";
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    if (issue?.path.join(".") === "features" && issue.code === "too_small") return "没有取得包含有效text描述的技术特征";
    return "模型字段类型与特征输出契约不一致";
  }
  return "模型返回结构与特征输出契约不一致";
}
