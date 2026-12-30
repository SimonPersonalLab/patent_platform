import { canExplore, workspacePage } from "@/modules/patent-search/server/search/workspace-search";
import type { SearchStrategy } from "../contracts/agent";
import type { AgentEvent } from "@/modules/conversations/contracts";
import {
  updateConversation,
  failAbortedConversation,
  type ConversationRecord,
} from "@/modules/conversations/server/service";
import type { registerStreamOperation } from "@/infrastructure/operations/cancellation";
import {
  searchPatents,
  searchPatentsPostgres,
} from "./services/patent-search/service";
import {
  OpenSearchNotConfiguredError,
  OpenSearchUnavailableError,
} from "./search/client";

export const confirmedSearchHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/** 用户已经确认完整条件，此阶段直接检索，不恢复智能体或生成模型总结。 */
export function createConfirmedPatentSearchStream(input: {
  conversation: ConversationRecord;
  resourceId: string;
  strategy: SearchStrategy;
  streamId: string;
  operation: ReturnType<typeof registerStreamOperation>;
}) {
  const { conversation, resourceId, strategy, streamId, operation } = input;
  const encoder = new TextEncoder();
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: AgentEvent) => {
        if (!closed)
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
      };
      const close = () => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      };
      operation.onCancel(async () => {
        try {
          await failAbortedConversation(resourceId, conversation.id, streamId);
        } finally {
          send({
            type: "error",
            code: "search_cancelled",
            message: "本次检索已停止，可重新应用筛选条件。",
            retryable: true,
          });
          send({ type: "done", status: "failed" });
          close();
          operation.finish();
        }
      });
      void operation
        .run(async () => {
          operation.signal.throwIfAborted();
          send({
            type: "conversation",
            conversationId: conversation.id,
            title: conversation.title,
          });
          send({
            type: "tool-start",
            tool: "searchPatentsTool",
            label: "查询专利库",
          });
          const params = {
            ...strategy,
            searchScope: "all" as const,
            ...(strategy.formula ? { traceFormulaGroups: true } : {}),
            browseAll: true,
            limit: 10,
          };
          let result;
          try {
            result = canExplore(strategy) ? await workspacePage(strategy, 10) : await searchPatents(params);
          } catch (error) {
            if (
              !(error instanceof OpenSearchNotConfiguredError) &&
              !(error instanceof OpenSearchUnavailableError)
            )
              throw error;
            operation.signal.throwIfAborted();
            result = await searchPatentsPostgres(
              params,
              error instanceof OpenSearchNotConfiguredError
                ? "not_configured"
                : "unavailable",
            );
          }
          operation.signal.throwIfAborted();
          const saved = await updateConversation(
            resourceId,
            conversation.id,
            {
              status: "completed",
              activeRunId: null,
              pendingApproval: null,
              searchResults: { strategy, ...result },
              lastMessagePreview:
                `已应用检索策略：${strategy.formula || strategy.keywords.join("、")}`.slice(0, 160),
            },
            streamId,
          );
          if (!saved) throw new Error("检索会话状态已变化");
          send({
            type: "tool-result",
            tool: "searchPatentsTool",
            summary: "专利检索完成",
          });
          send({ type: "search-results", data: saved.searchResults });
          send({ type: "done", status: "completed" });
        })
        .catch(async (error) => {
          if (operation.signal.aborted) return;
          console.error("Confirmed patent search failed", error);
          try {
            await updateConversation(
              resourceId,
              conversation.id,
              { status: "failed", activeRunId: null, pendingApproval: null },
              streamId,
            );
          } catch (saveError) {
            console.error("Failed to save search failure", saveError);
          }
          send({
            type: "error",
            code: "patent_search_failed",
            message: error && typeof error === "object" && "code" in error && error.code === "57014"
              ? "专利数据库检索超时，请确认 OpenSearch 配置与连接后重新应用筛选条件；已有结果已保留。"
              : "专利数据库检索未完成，请重新应用筛选条件；已有结果已保留。",
            retryable: true,
          });
          send({ type: "done", status: "failed" });
        })
        .finally(async () => {
          if (operation.signal.aborted) await operation.waitForCleanup();
          operation.finish();
          close();
        });
    },
    cancel() {
      closed = true;
      operation.abort();
    },
  });
}
