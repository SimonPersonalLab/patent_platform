import { z } from "zod";
import { parsedDisclosureSchema } from "@/modules/disclosure/contracts/parsed";
import { searchFormulaTemplateSchema } from "@/modules/patent-search/contracts/search-formula";
import { retrievalPlanSchema } from "@/modules/patent-search/contracts/retrieval";
import { featureHistoryFields } from "@/modules/patent-search/domain/feature-history";
import { readReportFormula } from "@/modules/report/domain/report-keyword-formula";
import { explorationSnapshotSchema, passageSchema } from "@/modules/patent-search/contracts/exploration";
import { explorationSources, featureStrategy, featureResultSources, filterResultSources, resultFilterSchema } from "@/modules/report/domain/result-sources";
import { validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  createConversation,
  getConversation,
  updateConversation,
} from "@/modules/conversations/server/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const snapshotSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  ipcList: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(30),
        name: z.string().max(500),
      }),
    )
    .max(20),
  keywords: z.array(z.string().trim().min(1).max(200)).max(30),
  keywordGroups: z
    .array(
      z.object({
        keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(15),
        operator: z.enum(["AND", "OR"]),
      }),
    )
    .max(30)
    .default([]),
  selectedTemplate: searchFormulaTemplateSchema,
  formula: z.string().trim().min(1).max(2000).nullable(),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative().default(0),
  results: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        title: z.string().max(2000),
        applicant: z.string().max(1000),
        publicationNumber: z.string().max(100),
        publicationDate: z.string().max(50),
        abstract: z.string().max(10000),
        retrievalRouteIds: z.array(z.string().min(1)).optional(),
        passage: passageSchema.optional(),
      }),
    )
    .max(20),
  confirmed: z.boolean(),
});
const inputSchema = snapshotSchema.extend({
  id: z.string().uuid().optional(),
  exploration: explorationSnapshotSchema.optional(),
  pageCursors: z.record(z.string().max(512)).optional(),
  resultFilter: resultFilterSchema.optional(),
  featureSearch: z.object({
    disclosure: parsedDisclosureSchema,
    retrievalPlan: retrievalPlanSchema,
    connector: z.enum(["OR", "AND"]).optional(),
    resultFilter: resultFilterSchema.optional(),
    candidates: z.array(snapshotSchema.shape.results.element).max(50).optional(),
    warnings: z.array(z.string().max(1000)).max(20),
  }).optional(),
}).transform((value, context) => {
  try {
    if (value.featureSearch) {
      const { retrievalPlan, resultFilter } = value.featureSearch;
      const sources = value.exploration ? explorationSources(featureStrategy(retrievalPlan, value.featureSearch.connector, value.exploration.counts?.solution ? value.featureSearch.disclosure.technicalSolution : undefined)) : featureResultSources(retrievalPlan);
      const allowed = new Set(sources.map(source => source.id));
      const selected = new Set(filterResultSources(sources, resultFilter ?? {}).map(source => source.id));
      if (!selected.size || value.results.some(item => item.retrievalRouteIds?.some(id => !allowed.has(id))
        || (item.retrievalRouteIds?.length && !item.retrievalRouteIds.some(id => selected.has(id))))) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: "检索来源与当前筛选条件不一致" });
        return z.NEVER;
      }
      const fields = featureHistoryFields(retrievalPlan, value.ipcList, value.featureSearch.connector);
      // 旧客户端可能仍只上传了首条式。以逐项校验后的完整计划为准。
      if ((value.formula !== null || fields.formula === null) && (value.keywords.length || !fields.keywords.length))
        return { ...value, ...fields };
    } else if (value.formula) {
      if (value.keywords.length) return value;
      if (value.selectedTemplate === "ipc-only" && value.ipcList.length) {
        validateWorkbenchFormula(value.formula);
        const { keywords, ipcCodes } = readReportFormula(value.formula, undefined, true);
        if (!keywords.length && ipcCodes.length) return value;
      }
    }
  } catch { /* 无效的逐项检索条件与空检索式统一返回参数错误。 */ }
  context.addIssue({ code: z.ZodIssueCode.custom, message: "请提供有效的检索条件" });
  return z.NEVER;
});

export async function POST(request: Request) {
  try {
    const { id, ...snapshot } = inputSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    const title = (snapshot.keywords.length ? snapshot.keywords : snapshot.ipcList.map(item => item.code)).slice(0, 3).join("、").slice(0, 80);
    const conversation = id
      ? await getConversation(resourceId, id)
      : await createConversation(
          resourceId,
          "search_formula",
          title || "专利检索式",
        );
    if (!conversation || conversation.type !== "search_formula")
      return Response.json({ error: "检索式记录不存在" }, { status: 404 });
    const saved = await updateConversation(resourceId, conversation.id, {
      title: title || "专利检索式",
      status: snapshot.confirmed ? "completed" : "active",
      searchResults: snapshot,
    });
    return Response.json(saved, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "检索式记录参数不正确" }, { status: 400 });
    console.error("Save search formula history failed", error);
    return Response.json({ error: "保存检索式记录失败" }, { status: 500 });
  }
}
