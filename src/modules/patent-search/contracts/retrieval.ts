import { formulaModesSchema } from "../domain/formula-set";
import { z } from "zod";
import { targetStructureSchema } from "@/shared/contracts/target-structure";
import { KEYWORD_INPUT_ROUTE_ID, MAX_FORMULA_KEYWORDS } from "../domain/formula-builder";
import { textFieldCodes } from "../domain/keyword-scopes";

const structureFields = targetStructureSchema.innerType().shape;
const preparedSchemeReviewSchema = z.object({
  basis: z.string().regex(/^[a-f0-9]{64}$/u),
  addedFeatures: z.array(structureFields.features.element),
  addedRelations: structureFields.relations,
  targets: structureFields.targets,
  scopes: z.array(z.object({ targetId: z.string().min(1), label: z.string().min(1), partial: z.boolean() })),
  pendingParts: z.array(z.object({ id: z.string().min(1), featureIds: z.array(z.string()), reason: z.string() })),
});

export const retrievalFeatureSchema = z.object({
  id: z.string().min(1),
  // 原文特征与短关键词分开约束，不能为满足关键词长度而截断参数和连接关系。
  text: z.string().min(1).max(120_000),
  importance: z.enum(["CORE", "KEY", "BASIC"]),
  isInnovation: z.boolean(),
  synonyms: z.array(z.string().min(1).max(100)).max(10),
});

export const technicalConceptSchema = z.object({
  term: z.string().trim().min(1).max(100),
  role: z.enum(["应用领域", "技术对象", "核心部件", "技术手段", "具体结构", "位置关系", "技术效果"]),
  priority: z.enum(["核心", "重要", "补充", "背景"]),
  source: z.string().trim().min(1).max(300),
});

const routeFields = (termLimit: number, groupLimit: number) => z.object({
  id: z.string().min(1),
  purpose: z.enum([
    "TOPIC",
    "CORE_FEATURE",
    "TECHNICAL_RELATION",
    "EXPANDED_TERM",
    "SEMANTIC",
  ]),
  label: z.string().min(1).max(200),
  keywords: z.array(z.string().min(1).max(100)).max(termLimit),
  keywordScopes: z.array(z.object({
    keyword: z.string().trim().min(1).max(100),
    fields: z.array(z.enum(textFieldCodes)).min(1).max(4),
  })).max(termLimit).optional(),
  concepts: z.array(technicalConceptSchema).max(16).optional(),
  initialRecommendation: z.object({
    items: z.array(z.object({
      code: z.string().max(30), description: z.string().max(500),
      evidence: z.object({
        code: z.string().max(30), score: z.number(), lexical: z.number(), similarity: z.number().optional(),
        support: z.number().optional(), sample: z.number().optional(), families: z.number().optional(),
        semanticSample: z.number().optional(), objectMatch: z.boolean().optional(), methodMatch: z.boolean().optional(),
        parents: z.array(z.string().max(30)).max(2),
      }),
    })).max(5),
    trials: z.array(z.object({
      label: z.string().max(20), formula: z.string().max(2500), count: z.number(), inspected: z.number(), matched: z.number(),
    })).max(5).optional(),
  }).optional(),
  suggestedSynonyms: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  suggestedRelatedTerms: z.array(z.string().trim().min(1).max(100)).max(10).optional(),
  keywordCandidates: z.array(z.object({ term: z.string().trim().min(1).max(100), sourceTerm: z.string().trim().min(1).max(100), relation: z.enum(["NORMALIZED", "SYNONYM", "NEAR", "BROADER", "NARROWER", "ACTION", "RELATION", "ENGLISH", "RELATED"]) })).max(30).optional(),
  keywordGroups: z.array(z.object({ keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(groupLimit), operator: z.enum(["AND", "OR"]) })).max(groupLimit).optional(),
  ipcCandidates: z.array(z.object({ code: z.string().min(1).max(30), validationStatus: z.enum(["FORMAT_VALID_VERSION_UNVERIFIED", "USER_ENTERED_UNVERIFIED"]) })).max(10).optional(),
  keywordQuery: z.object({
    fields: z.array(z.enum(["title", "abstract", "claims", "description"])).min(1),
    terms: z.array(z.string().trim().min(1).max(100)).max(termLimit),
    groups: z.array(z.object({ keywords: z.array(z.string().min(1).max(100)).min(1).max(groupLimit), operator: z.enum(["AND", "OR"]) })).max(groupLimit).optional(),
    operator: z.enum(["any", "all"]), ipcCodes: z.array(z.string().min(1).max(30)).max(10),
  }).optional(),
  queryStatus: z.enum(["pending_validation", "confirmed"]).optional(),
  keywordStatus: z.enum(["ready", "needs_confirmation"]).optional(),
  keywordMatch: z.enum(["any", "all"]),
  ipcCodes: z.array(z.string().min(1).max(30)).max(10),
  semanticQuery: z.string().max(4_000).optional(),
  featureId: z.string().optional(),
  formula: z.string().trim().max(2000).optional(),
  formulaMode: z.enum(["auto", "manual"]).optional(),
  /** 报告逐特征查询默认只用关键词；IPC候选仍独立保留。 */
  ipcPolicy: z.enum(["prefer", "strict"]).optional(),
  inactiveIpc: z.array(z.string().min(1).max(30)).max(10).optional(),
  /** 按新增关键词保存未生效的候选。空列表也记录，避免重复推荐。 */
  ipcSuggestions: z.array(z.object({
    keyword: z.string().min(1).max(100),
    codes: z.array(z.string().min(1).max(30)).max(5),
    unverified: z.boolean().optional(),
  })).max(termLimit).optional(),
  searchModes: formulaModesSchema.optional(),
  inactiveKeywords: z.array(z.string().min(1).max(100)).max(termLimit).optional(),
  groupConnector: z.enum(["AND", "OR"]).optional(),
  searchMode: z.enum(["keywords", "keywords_ipc", "ipc"]).optional(),
  /** 暂时仅用分类号时保留人工调整过的关键词布尔逻辑，不参与当前检索。 */
  savedKeywordFormula: z.string().trim().max(2000).optional(),
});

const routeSchema = (termLimit: number, groupLimit: number) => {
  const fields = routeFields(termLimit, groupLimit);
  // 首次编辑前保留提取结果。历史记录和草稿恢复后仍可按特征重置，不参与实际查询。
  return fields.extend({
    initialTerms: fields.pick({
      keywords: true, keywordGroups: true, keywordScopes: true, keywordStatus: true, ipcCodes: true,
      ipcPolicy: true, inactiveIpc: true, ipcCandidates: true, searchMode: true, formulaMode: true, formula: true,
      savedKeywordFormula: true, searchModes: true, inactiveKeywords: true, groupConnector: true,
    }).optional(),
  });
};

export const retrievalRouteSchema = routeSchema(10, 8);
export const keywordInputRouteSchema = routeSchema(MAX_FORMULA_KEYWORDS, MAX_FORMULA_KEYWORDS).extend({
  id: z.literal(KEYWORD_INPUT_ROUTE_ID),
  purpose: z.literal("TOPIC"),
});

export const retrievalPlanSchema = z.object({
  mode: z.literal("feature-semantic").optional(),
  /** 保留历史 mode 标识；此字段记录报告实际执行的召回方式。 */
  retrievalMethod: z.enum(["keyword", "hybrid"]).optional(),
  relevanceMethod: z.enum(["feature-count", "retrieval-feature-count"]).optional(),
  preparationStage: z.enum(["features", "queries"]).optional(),
  queryScope: z.literal("L1").optional(),
  targetStructure: targetStructureSchema.optional(),
  structureReviewRequired: z.boolean().optional(),
  schemeReview: preparedSchemeReviewSchema.optional(),
  warnings: z.array(z.string().max(1000)).max(20).optional(),
  features: z.array(retrievalFeatureSchema).min(1),
  routes: z.array(z.union([retrievalRouteSchema, keywordInputRouteSchema])).min(1),
}).superRefine((plan, context) => {
  plan.routes.forEach((route, index) => {
    if (!route.keywords.length && !(route.searchMode === "ipc" && route.ipcCodes.length) && !(plan.mode === "feature-semantic" && route.keywordStatus === "needs_confirmation"))
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["routes", index, "keywords"], message: "该检索条件缺少关键词" });
  });
});

export const candidateFeatureMatchSchema = z.object({
  featureId: z.string().min(1),
  field: z.enum(["title", "abstract"]),
  quote: z.string().trim().min(1).max(2000),
  reason: z.string().trim().min(1).max(300),
});

export const candidateScreeningSchema = z.object({
  id: z.string().min(1),
  proceed: z.boolean(),
  reason: z.string().min(1).max(500),
  matchedFeatureIds: z.array(z.string().min(1)).default([]),
  featureMatches: z.array(candidateFeatureMatchSchema).optional(),
  partialFeatureIds: z.array(z.string().min(1)).optional(),
  partialFeatureMatches: z.array(candidateFeatureMatchSchema).optional(),
});

export const retrievalRoundSchema = z.object({
  routeId: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(["completed", "pending_vector_index", "pending_fulltext_index", "failed"]),
  reason: z.string().max(500).optional(),
  total: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
});

export type RetrievalPlan = z.infer<typeof retrievalPlanSchema>;
