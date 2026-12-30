import { canExplore, workspacePage } from "@/modules/patent-search/server/search/workspace-search";
import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { patentSearchStrategySchema } from "@/modules/patent-search/contracts/agent";
import {
  createConversation,
  getConversation,
  reclaimStaleSearchConversation,
  titleFromMessage,
  updateConversation,
} from "@/modules/conversations/server/service";
import { searchPatents, searchPatentsPostgres } from "@/modules/patent-search/server/services/patent-search/service";
import { OpenSearchNotConfiguredError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z
  .object({
    conversationId: z.string().uuid().optional(),
    strategy: patentSearchStrategySchema,
  })
  .strict();

/** 工作台表单的“应用策略并检索”即用户确认；AI 待确认任务仍走 approvals。 */
export async function POST(request: Request) {
  try {
    const input = requestSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    let conversation = input.conversationId
      ? await getConversation(resourceId, input.conversationId)
      : null;
    if (input.conversationId && !conversation)
      return Response.json(
        { error: "检索会话不存在或已过期" },
        { status: 404 },
      );
    if (conversation && conversation.type !== "search")
      return Response.json(
        { error: "请在专利检索会话中应用策略" },
        { status: 409 },
      );
    const existingConversation = !!conversation;
    if (
      conversation?.pendingApproval ||
      conversation?.status === "awaiting_approval"
    )
      return Response.json(
        { error: "请先确认或取消当前 AI 策略" },
        { status: 409 },
      );
    let reclaimed = false;
    if (conversation?.status === "active") {
      reclaimed = await reclaimStaleSearchConversation(resourceId, conversation.id);
      if (!reclaimed)
        return Response.json(
          { error: "上一条检索仍在生成中，请稍候；若长时间无响应约 1.5 分钟后自动恢复" },
          { status: 409 },
        );
    }
    const searchParams = {
        ...input.strategy,
        searchScope: "all" as const,
        ...(input.strategy.formula ? { traceFormulaGroups: true } : {}),
        browseAll: true as const,
        limit: 10,
    };
    let searchResult;
    try {
      searchResult = canExplore(input.strategy) ? await workspacePage(input.strategy, 10) : await searchPatents(searchParams);
    } catch (error) {
      if (!(error instanceof OpenSearchUnavailableError) && !(error instanceof OpenSearchNotConfiguredError)) throw error;
      if (error instanceof OpenSearchUnavailableError) console.warn("OpenSearch 不可用，工作台使用标题/摘要降级检索");
      searchResult = await searchPatentsPostgres(searchParams, error instanceof OpenSearchNotConfiguredError ? "not_configured" : "unavailable");
    }
    const result = {
      strategy: input.strategy,
      ...searchResult,
    };
    if (!conversation)
      conversation = await createConversation(
        resourceId,
        "search",
        titleFromMessage(input.strategy.topic),
      );
    const saved = await updateConversation(resourceId, conversation.id, {
      status: "completed",
      lastMessagePreview: reclaimed ? "上次请求已中断，可重新发起" :
        `已应用检索策略：${input.strategy.formula || input.strategy.keywords.join("、")}`.slice(0, 160),
      searchResults: result,
    }, undefined, existingConversation);
    if (!saved)
      return Response.json({ error: "会话状态已变化，请稍后重新检索" }, { status: 409 });
    return Response.json({
      conversationId: conversation.id,
      searchResults: saved.searchResults,
      degraded: searchResult.degraded === true,
      ...(searchResult.degraded ? { message: searchResult.degradationNotice } : {}),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "权利要求及说明书检索需配置 OpenSearch"
    )
      return Response.json(
        { error: "全文检索尚未配置 OpenSearch 服务地址，请配置后重试" },
        { status: 503 },
      );
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json(
        {
          error:
            error instanceof z.ZodError
              ? error.issues.map((issue) => issue.message).join("；")
              : "检索参数不正确",
        },
        { status: 400 },
      );
    console.error("Patent workbench search failed", error);
    return Response.json(
      { error: "检索未完成，请稍后重试，已有结果已保留" },
      { status: 500 },
    );
  }
}
