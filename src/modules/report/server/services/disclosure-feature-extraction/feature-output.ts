import { z } from "zod";
import { featureRelationTypeSchema } from "@/shared/contracts/target-structure";

export const featureKinds = z.array(z.enum(["STRUCTURE", "CONNECTION", "METHOD", "CONTROL", "ALGORITHM", "PARAMETER", "FUNCTION"])).max(7);
export const importanceCandidate = z.enum(["CORE", "IMPORTANT", "BASIC", "ADDITIONAL", "EMBODIMENT", "UNDETERMINED"]);
export const technicalDetails = z.object({ subject: z.string().trim().max(500).optional(), object: z.string().trim().max(500).optional(), action: z.string().trim().max(500).optional(), condition: z.string().trim().max(500).optional(), relationship: z.string().trim().max(500).optional(), effect: z.string().trim().max(500).optional() });
// 编号引用可能覆盖多句；仍逐条校验原文，不能沿用旧的8段长引用数量上限。
export const referencesSchema = z.array(z.object({ sourceId: z.string().min(1), quote: z.string().trim().min(1).max(4000) }));
export const parametersSchema = z.array(z.object({ name: z.string().trim().max(200), value: z.string().trim().max(200), unit: z.string().trim().max(80).optional(), operator: z.string().trim().max(80).optional() })).max(20);
/** 参数是辅助索引；单项异常不丢弃其他参数，也不影响特征、引用和关系。 */
export function normalizeFeatureParameters(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const raw = item as Record<string, unknown>;
    const candidate = { ...raw,
      value: typeof raw.value === "number" && Number.isFinite(raw.value) ? String(raw.value) : raw.value,
      ...(raw.unit === null ? { unit: undefined } : {}), ...(raw.operator === null ? { operator: undefined } : {}) };
    const parsed = parametersSchema.element.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  }).slice(0, 20);
  return items.length || !value.length ? items : undefined;
}
export const auxiliaryParametersSchema = z.preprocess(normalizeFeatureParameters, parametersSchema.optional());
export const levelSchema = z.enum(["SYSTEM", "MODULE", "PROCESS", "SUBFEATURE", "UNKNOWN"]);
export const logicSchema = z.enum(["AND", "OR", "SEQUENCE", "CONDITIONAL", "UNKNOWN", "NOT_APPLICABLE"]);
export const featureOutput = z.object({
  features: z.array(z.object({ text: z.string().trim().min(2).max(2000), originalText: z.string().optional(), references: referencesSchema.optional(), type: z.enum(["CORE", "ADDITIONAL", "ALTERNATIVE", "DETAIL"]).optional(), hierarchyLevel: z.enum(["L1", "L2", "UNKNOWN"]).optional(), unitIds: z.array(z.string().min(1)).optional(), featureKinds: featureKinds.optional(), importanceCandidate: importanceCandidate.optional(), technicalDetails: technicalDetails.optional(), featureLevel: levelSchema.optional(), parentIndex: z.number().int().positive().optional(), parameters: auxiliaryParametersSchema, uncertainties: z.array(z.string().trim().min(1).max(500)).max(10).optional(), groups: z.array(z.string()).optional() })).min(1),
  groups: z.array(z.object({ id: z.string().min(1), description: z.string().min(1) })).optional(),
  relations: z.array(z.object({ from: z.number().int().positive(), to: z.number().int().positive(), type: featureRelationTypeSchema.optional(), description: z.string().trim().min(1).max(500).optional(), logic: logicSchema.optional(), references: referencesSchema.optional(), uncertainty: z.string().max(500).optional() })).optional(),
  alternatives: z.array(z.array(z.number().int().positive()).min(2)).optional(),
});
export type FeatureExtractionOutput = z.infer<typeof featureOutput>;
