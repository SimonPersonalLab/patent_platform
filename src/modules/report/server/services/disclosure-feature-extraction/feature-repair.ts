import { z } from "zod";
import { featureOutput, type FeatureExtractionOutput } from "./feature-output";

// 补丁与首次提取共用字段契约，避免异常元数据覆盖已经保存的参数和证据。
const feature = featureOutput.shape.features.element;
export const featureRepairEnvelope = z.object({
  updates: z.array(z.object({ featureIndex: z.number().int().positive(), feature })),
  additions: z.array(feature),
  removals: z.array(z.number().int().positive()),
  addedRelations: z.array(featureOutput.shape.relations.unwrap().element.extend({ description: z.string().trim().min(1).max(500) })),
}).strict();

const primaryFeature = feature.omit({ parentIndex: true }).extend({ hierarchyLevel: z.literal("L1").default("L1") });
export const primaryFeatureRepairEnvelope = featureRepairEnvelope.extend({
  updates: z.array(z.object({ featureIndex: z.number().int().positive(), feature: primaryFeature })),
  additions: z.array(primaryFeature),
});

/** 只允许修改校验指出的条目；先使用原序号应用补丁，再统一重映射图引用。 */
export function applyFeatureRepair(original: FeatureExtractionOutput, patch: z.infer<typeof featureRepairEnvelope>, editableIndices: number[], allowedUnitIds: string[]) {
  const editable = new Set(editableIndices), changed = new Set<number>(), removed = new Set(patch.removals);
  for (const index of [...patch.updates.map(item => item.featureIndex), ...patch.removals]) {
    if (!editable.has(index) || !original.features[index - 1]) throw new Error("局部修复试图修改已有效或不存在的特征");
    if (changed.has(index)) throw new Error("局部修复包含重复或冲突操作");
    changed.add(index);
  }
  if (original.features.some((item, i) => item.parentIndex && removed.has(item.parentIndex) && !changed.has(i + 1)))
    throw new Error("局部修复不能删除仍被保留的冻结子项所引用的父级");
  for (const item of patch.additions) {
    if (!item.unitIds?.length || item.unitIds.some(id => !allowedUnitIds.includes(id))) throw new Error("新增特征超出待修复技术单元范围");
  }
  const features: Array<Record<string, unknown>> = original.features.map(item => ({ ...item }));
  for (const { featureIndex, feature: next } of patch.updates) {
    const previous = original.features[featureIndex - 1];
    if (next.unitIds?.some(id => !allowedUnitIds.includes(id))) throw new Error("修复特征超出待修复技术单元范围");
    features[featureIndex - 1] = { ...previous, ...next, originalText: previous.originalText || previous.text,
      ...(next.hierarchyLevel === "L1" ? { parentIndex: undefined } : {}),
      parameters: Array.isArray(next.parameters) && next.parameters.length ? next.parameters : previous.parameters,
      technicalDetails: { ...previous.technicalDetails, ...(next.technicalDetails as object || {}) },
      references: Array.isArray(next.references) && next.references.length ? next.references : previous.references };
  }
  features.push(...patch.additions);
  const kept = features.map((_, index) => index + 1).filter(index => !removed.has(index));
  const indexMap = new Map(kept.map((old, index) => [old, index + 1]));
  const warnings: string[] = [];
  const validEdge = (from: number, to: number) => indexMap.has(from) && indexMap.has(to) && from !== to;
  for (const relation of patch.addedRelations) {
    if (!validEdge(relation.from, relation.to) || ![relation.from, relation.to].some(index => changed.has(index) || index > original.features.length))
      throw new Error("新增关系必须关联实际修复或新增的特征");
  }
  const relations = [...(original.relations || []), ...patch.addedRelations].filter(relation => {
    if (validEdge(relation.from, relation.to)) return true;
    warnings.push("局部修复移除特征后，关联关系需重新核对，未保留失效引用。"); return false;
  }).map(relation => ({ ...relation, from: indexMap.get(relation.from)!, to: indexMap.get(relation.to)! }));
  const alternatives = (original.alternatives || []).flatMap(branch => {
    if (branch.some(index => removed.has(index))) { warnings.push("局部修复涉及替代分支，需重新核对原文中的替代关系。"); return []; }
    return [branch.map(index => indexMap.get(index)!)];
  });
  return { value: { ...original, features: kept.map(index => {
    const item = features[index - 1];
    return { ...item, parentIndex: typeof item.parentIndex === "number" ? indexMap.get(item.parentIndex) : undefined };
  }), relations, alternatives }, warnings };
}
