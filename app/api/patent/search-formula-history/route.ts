import { z } from "zod";
import { parsedDisclosureSchema } from "@/modules/disclosure/contracts/parsed";
import { searchFormulaTemplateSchema } from "@/modules/patent-search/contracts/search-formula";
import { retrievalPlanSchema } from "@/modules/patent-search/contracts/retrieval";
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
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(30),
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
  formula: z.string().trim().min(1).max(2000),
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
      }),
    )
    .max(20),
  confirmed: z.boolean(),
});
const inputSchema = snapshotSchema.extend({
  id: z.string().uuid().optional(),
  pageCursors: z.record(z.string().max(512)).optional(),
  featureSearch: z.object({
    disclosure: parsedDisclosureSchema,
    retrievalPlan: retrievalPlanSchema,
    candidates: z.array(snapshotSchema.shape.results.element).max(50).optional(),
    warnings: z.array(z.string().max(1000)).max(20),
  }).optional(),
});

export async function POST(request: Request) {
  try {
    const { id, ...snapshot } = inputSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    const title = snapshot.keywords.slice(0, 3).join("、").slice(0, 80);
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
