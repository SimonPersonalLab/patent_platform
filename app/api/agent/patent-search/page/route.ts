import { savedRound, workspacePage } from "@/modules/patent-search/server/search/workspace-search";
import { resultPageSchema } from "@/modules/patent-search/contracts/exploration";
import { z } from "zod";
import { patentSearchStrategySchema } from "@/modules/patent-search/contracts/agent";
import { searchPatents, searchPatentsPostgres } from "@/modules/patent-search/server/services/patent-search/service";
import { OpenSearchNotConfiguredError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z
  .object({
    strategy: patentSearchStrategySchema,
    cursor: z.string().max(4096).optional(),
    semanticOnly: z.boolean().optional(),
    roundId: z.string().uuid().optional(), routes: resultPageSchema.shape.routes,
    layer: resultPageSchema.shape.layer,
  })
  .strict();

/** 只读取当前筛选条件的下一页，不建立或更新会话记录。 */
export async function POST(request: Request) {
  try {
    const { strategy, cursor, semanticOnly, roundId, routes, layer } = schema.parse(await request.json());
    if (roundId) {
      const round = await savedRound(roundId, "search");
      const original = patentSearchStrategySchema.parse(round.strategy);
      if (JSON.stringify(original) !== JSON.stringify(strategy))
        return Response.json({ error: "检索条件已变更，请重新打开本轮结果" }, { status: 409 });
      return Response.json(await workspacePage(original, 10, { cursor, routes, layer, saved: round.exploration }));
    }
    const params = {
        ...strategy,
        searchScope: "all" as const,
        ...(strategy.formula ? { traceFormulaGroups: true } : {}),
        browseAll: true as const,
        limit: 10,
        cursor,
        semanticOnly,
    };
    if (semanticOnly && (cursor?.startsWith("pg:") || strategy.docNumber || strategy.formula))
      return Response.json({ error: "当前检索不支持语义补充" }, { status: 400 });
    if (cursor?.startsWith("pg:")) return Response.json(await searchPatentsPostgres(params));
    try {
      const result = await searchPatents(params);
      if (semanticOnly && !["ready", "empty"].includes(result.retrieval?.vector.status ?? ""))
        return Response.json({ error: "语义补充暂不可用，请清除来源筛选或重试" }, { status: 503 });
      return Response.json(result);
    } catch (error) {
      if (!cursor && !semanticOnly && error instanceof OpenSearchNotConfiguredError)
        return Response.json(await searchPatentsPostgres(params, "not_configured"));
      throw error;
    }
  } catch (error) {
    if (error instanceof OpenSearchUnavailableError)
      return Response.json({ error: "全文检索暂不可用，请重新检索以使用标题/摘要降级结果" }, { status: 503 });
    if (
      error instanceof Error &&
      error.message === "权利要求及说明书检索需配置 OpenSearch"
    )
      return Response.json(
        { error: "全文检索尚未配置 OpenSearch 服务地址，请配置后重试" },
        { status: 503 },
      );
    if (
      error instanceof z.ZodError ||
      error instanceof SyntaxError ||
      (error instanceof Error && error.message === "分页游标无效")
    )
      return Response.json(
        { error: "分页参数无效，请重新检索" },
        { status: 400 },
      );
    console.error("Patent result page failed", error);
    return Response.json(
      { error: "结果加载失败，请稍后重试" },
      { status: 500 },
    );
  }
}
