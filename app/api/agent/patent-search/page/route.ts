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
  })
  .strict();

/** 只读取当前筛选条件的下一页，不建立或更新会话记录。 */
export async function POST(request: Request) {
  try {
    const { strategy, cursor } = schema.parse(await request.json());
    const params = {
        ...strategy,
        searchScope: "all" as const,
        browseAll: true as const,
        limit: 10,
        cursor,
    };
    if (cursor?.startsWith("pg:")) return Response.json(await searchPatentsPostgres(params));
    try {
      return Response.json(await searchPatents(params));
    } catch (error) {
      if (!cursor && error instanceof OpenSearchNotConfiguredError)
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
