import { randomUUID } from "node:crypto";
import type { ConversationType } from "../contracts";
import { patentMemory } from "../../../infrastructure/ai/memory";
import { ensureMastraStore, mastraStore } from "../../../infrastructure/database/mastra-store";
import type { RagResult } from "../../qa/contracts/rag";
import { summarizeEvidenceTurn } from "../../qa/server/rag/evidence-history";
import type { QaEvidenceRecall } from "../../qa/server/rag/evidence-history";
import { restoreCitationSources } from "../../qa/server/rag/citation-sources";
import { publicQaMessages } from "../../qa/server/rag/qa-answer";
import { getPatentApplicationDates } from "../../patents/server/repository";
import { isInternalSearchMessage } from "../../patent-search/client/history";
import { readLatestPatentSearchResult } from "../../patent-search/client/result-history";
import { restorePendingSearchIntent } from "@/modules/patent-search/server/search-strategy/intent";

export interface ConversationRecord {
  id: string;
  resourceId: string;
  type: ConversationType;
  title: string;
  titleIsCustom: boolean;
  status: string;
  activeRunId: string | null;
  pendingApproval: unknown;
  lastMessagePreview: string | null;
  hasSearchSnapshot?: boolean;
  searchResults: unknown;
  createdAt: string;
  updatedAt: string;
}

type ConversationSummary = Pick<
  ConversationRecord,
  "id" | "type" | "title" | "status" | "updatedAt" | "lastMessagePreview" | "hasSearchSnapshot"
>;

let tablesReady: Promise<void> | undefined;

async function ensureTables() {
  await ensureMastraStore();
  if (!tablesReady) {
    tablesReady = (async () => {
      await mastraStore.db.none(`
        CREATE TABLE IF NOT EXISTS mastra_agent.agent_conversations (
          id UUID PRIMARY KEY,
          resource_id TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('qa', 'search', 'report', 'disclosure', 'analysis', 'search_formula')),
          title TEXT NOT NULL,
          title_is_custom BOOLEAN NOT NULL DEFAULT FALSE,
          status TEXT NOT NULL DEFAULT 'active',
          active_run_id TEXT,
          pending_approval JSONB,
          last_message_preview TEXT,
          search_results JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agent_conversations_resource_updated_idx
          ON mastra_agent.agent_conversations(resource_id, updated_at DESC);
        ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS search_results JSONB;
        ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS title_is_custom BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS qa_turn_counter BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS active_stream_id UUID;
        ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS report_last_activity_at TIMESTAMPTZ;
        -- 历史记录没有可靠的用户活动时间；给予一次完整保留期，不将后台更新时间当作用户活动。
        UPDATE mastra_agent.agent_conversations SET report_last_activity_at = NOW(), expires_at = NOW() + INTERVAL '10 days'
          WHERE type = 'report' AND report_last_activity_at IS NULL;
        ALTER TABLE mastra_agent.agent_conversations
          DROP CONSTRAINT IF EXISTS agent_conversations_type_check;
        ALTER TABLE mastra_agent.agent_conversations
          ADD CONSTRAINT agent_conversations_type_check
          CHECK (type IN ('qa', 'search', 'report', 'disclosure', 'analysis', 'search_formula'));
        CREATE TABLE IF NOT EXISTS mastra_agent.qa_message_sources (
          conversation_id UUID NOT NULL REFERENCES mastra_agent.agent_conversations(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL,
          result JSONB NOT NULL,
          PRIMARY KEY (conversation_id, message_id)
        );
        ALTER TABLE mastra_agent.qa_message_sources ADD COLUMN IF NOT EXISTS turn_number BIGINT;
        CREATE UNIQUE INDEX IF NOT EXISTS qa_message_sources_turn_idx
          ON mastra_agent.qa_message_sources(conversation_id, turn_number);
      `);
    })().catch((error) => {
      tablesReady = undefined;
      throw error;
    });
  }
  await tablesReady;
}

export async function ensureConversationStorage() {
  await ensureTables();
}

function toSummary(row: Record<string, unknown>): ConversationSummary {
  return {
    id: String(row.id),
    type: row.type as ConversationType,
    title: String(row.title),
    ...(row.has_search_snapshot ? { hasSearchSnapshot: true } : {}),
    status: String(row.status),
    lastMessagePreview: row.last_message_preview
      ? String(row.last_message_preview)
      : null,
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function toRecord(row: Record<string, unknown>): ConversationRecord {
  const snapshot = row.type === "search" ? readLatestPatentSearchResult(row.search_results) : null;
  return {
    ...toSummary(row),
    resourceId: String(row.resource_id),
    titleIsCustom: row.title_is_custom === true,
    activeRunId: row.active_run_id ? String(row.active_run_id) : null,
    pendingApproval: row.type === "search" && row.status === "awaiting_approval"
      ? restorePendingSearchIntent(row.pending_approval, typeof row.last_message_preview === "string" ? row.last_message_preview : null)
      : row.pending_approval,
    searchResults: row.type === "search" ? (snapshot ? { ...snapshot.result, searchedAt: snapshot.searchedAt } : null) : row.search_results,
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

export function titleFromMessage(message: string) {
  return message.replace(/\s+/g, " ").trim().slice(0, 30) || "新对话";
}

export async function cleanupExpiredConversations() {
  await ensureTables();
  const rows = await mastraStore.db.any<{ id: string }>(
    "DELETE FROM mastra_agent.agent_conversations WHERE type <> 'report' AND expires_at < NOW() RETURNING id",
  );
  await Promise.all(
    rows.map((row) => patentMemory.deleteThread(row.id).catch(() => undefined)),
  );
  // 报告任务带有独立租约，清理由报告模块协调，避免删除运行中的任务。
  const { cleanupExpiredReportConversations } = await import("../../report/server/task-service");
  await cleanupExpiredReportConversations();
}

// 单实例生产部署：仅回收由 chat 流驱动的会话，不修改报告或交底书任务。
export async function reclaimInterruptedConversations() {
  await ensureTables();
  await mastraStore.db.none(`UPDATE mastra_agent.agent_conversations
    SET status = 'failed', active_stream_id = NULL,
        last_message_preview = '上次请求因服务重启中断，可重新发起', updated_at = NOW()
    WHERE type IN ('qa', 'search') AND status = 'active'`);
}

export async function startConversationStream(resourceId: string, id: string, streamId: string, preview: string) {
  await ensureTables();
  return mastraStore.db.oneOrNone(
    `UPDATE mastra_agent.agent_conversations SET status = 'active', active_stream_id = $3,
       pending_approval = CASE WHEN type = 'search' THEN NULL ELSE pending_approval END,
       active_run_id = CASE WHEN type = 'search' THEN NULL ELSE active_run_id END,
       last_message_preview = $4, updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND expires_at >= NOW()
       AND (type <> 'search' OR status <> 'active' OR active_stream_id IS NULL) RETURNING id`,
    [id, resourceId, streamId, preview],
  );
}

export async function startApprovalStream(resourceId: string, id: string, streamId: string, runId: string, toolCallId: string) {
  await ensureTables();
  return mastraStore.db.oneOrNone(
    `UPDATE mastra_agent.agent_conversations SET status = 'active', active_stream_id = $3,
       pending_approval = NULL, last_message_preview = '正在处理检索确认', updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND status = 'awaiting_approval' AND expires_at >= NOW()
       AND pending_approval->>'runId' = $4 AND pending_approval->>'toolCallId' = $5 RETURNING id`,
    [id, resourceId, streamId, runId, toolCallId],
  );
}

export async function touchConversation(resourceId: string, id: string, streamId: string) {
  await ensureTables();
  return !!(await mastraStore.db.oneOrNone(
    `UPDATE mastra_agent.agent_conversations SET updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND status = 'active' AND active_stream_id = $3 RETURNING id`,
    [id, resourceId, streamId],
  ));
}

export async function failAbortedConversation(resourceId: string, id: string, streamId: string) {
  await ensureTables();
  return !!(await mastraStore.db.oneOrNone(
    `UPDATE mastra_agent.agent_conversations SET status = 'failed', active_stream_id = NULL,
       active_run_id = NULL, pending_approval = NULL,
       last_message_preview = '本次请求已中止，可重新发起', updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND active_stream_id = $3 AND status = 'active' RETURNING id`,
    [id, resourceId, streamId],
  ));
}

export async function saveInterruptedQaAnswer(resourceId: string, id: string, messageId: string, text: string) {
  const answer = text.trim();
  if (!answer || !(await getConversation(resourceId, id))) return;
  await patentMemory.saveMessages({ messages: [{
    id: messageId,
    threadId: id,
    resourceId,
    role: "assistant",
    createdAt: new Date(),
    content: { format: 2, parts: [{ type: "text", text: `${answer}\n\n（生成已中止）` }] },
  }] });
}

// 条件更新与心跳在数据库中串行化，避免用读取到的旧时间戳接管活跃流。
export async function reclaimStaleSearchConversation(resourceId: string, id: string) {
  await ensureTables();
  return !!(await mastraStore.db.oneOrNone(
    `UPDATE mastra_agent.agent_conversations
     SET status = 'completed', active_stream_id = NULL,
         last_message_preview = '上次请求已中断，可重新发起', updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND type = 'search' AND status = 'active'
       AND (pending_approval IS NULL OR pending_approval = 'null'::jsonb)
       AND updated_at <= NOW() - INTERVAL '90 seconds'
     RETURNING id`,
    [id, resourceId],
  ));
}

export async function createConversation(
  resourceId: string,
  type: ConversationType,
  title: string,
  { titleIsCustom = false } = {},
) {
  await ensureTables();
  const id = randomUUID();
  const row = await mastraStore.db.one<Record<string, unknown>>(
    `INSERT INTO mastra_agent.agent_conversations
      (id, resource_id, type, title, title_is_custom, expires_at, report_last_activity_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + CASE WHEN $3 = 'report' THEN INTERVAL '10 days' ELSE INTERVAL '30 days' END,
       CASE WHEN $3 = 'report' THEN NOW() ELSE NULL END) RETURNING *`,
    [id, resourceId, type, title, titleIsCustom],
  );
  return toRecord(row);
}

export async function getConversation(resourceId: string, id: string) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    "SELECT * FROM mastra_agent.agent_conversations WHERE id = $1 AND resource_id = $2 AND expires_at >= NOW()",
    [id, resourceId],
  );
  return row ? toRecord(row) : null;
}

export async function listConversations(
  resourceId: string,
  type?: ConversationType,
  { summary = false } = {},
) {
  await cleanupExpiredConversations();
  const columns = summary
    ? `id, type, title, status, updated_at, last_message_preview,
       (type = 'search_formula' AND search_results ? 'formula' OR
        type = 'search' AND status = 'completed' AND search_results ? 'strategy' AND search_results ? 'items') AS has_search_snapshot`
    : "*";
  const rows = await mastraStore.db.any<Record<string, unknown>>(
    `SELECT ${columns} FROM mastra_agent.agent_conversations
     WHERE resource_id = $1${type ? " AND type = $2" : ""}
     ORDER BY updated_at DESC, id DESC`,
    type ? [resourceId, type] : [resourceId],
  );
  return summary ? rows.map(toSummary) : rows.map(toRecord);
}

export async function updateConversation(
  resourceId: string,
  id: string,
  patch: Partial<
    Pick<
      ConversationRecord,
      | "title"
      | "titleIsCustom"
      | "status"
      | "activeRunId"
      | "pendingApproval"
      | "lastMessagePreview"
      | "searchResults"
    >
  >,
  expectedStreamId?: string,
  onlyWhenNotActive = false,
) {
  await ensureTables();
  const shouldUpdateRun = patch.activeRunId !== undefined;
  const shouldUpdateApproval = patch.pendingApproval !== undefined;
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `UPDATE mastra_agent.agent_conversations SET
      title = COALESCE($3, title), status = COALESCE($4, status),
      active_run_id = CASE WHEN $5 THEN $6 ELSE active_run_id END,
      pending_approval = CASE WHEN $7 THEN $8::jsonb ELSE pending_approval END,
      last_message_preview = COALESCE($9, last_message_preview),
      search_results = CASE WHEN $10 THEN
        CASE WHEN type = 'search' AND jsonb_typeof($11::jsonb->'items') = 'array' THEN
          ($11::jsonb - 'history') || jsonb_build_object('searchedAt', NOW())
          ELSE $11::jsonb END
        ELSE search_results END,
      title_is_custom = COALESCE($12, title_is_custom),
      updated_at = NOW(), expires_at = CASE WHEN type = 'report' THEN expires_at ELSE NOW() + INTERVAL '30 days' END
     WHERE id = $1 AND resource_id = $2 AND ($13::uuid IS NULL OR active_stream_id = $13::uuid)
       AND (NOT $14::boolean OR (status <> 'active' AND status <> 'awaiting_approval'
         AND (pending_approval IS NULL OR pending_approval = 'null'::jsonb))) RETURNING *`,
    [
      id,
      resourceId,
      patch.title ?? null,
      patch.status ?? null,
      shouldUpdateRun,
      patch.activeRunId ?? null,
      shouldUpdateApproval,
      // 显式清除待确认策略时写 SQL NULL；JSON.stringify(null) 会留下 JSONB null，
      // 导致后续 onlyWhenNotActive 的条件更新把已完成会话误判为仍有待确认策略。
      patch.pendingApproval == null
        ? null
        : JSON.stringify(patch.pendingApproval),
      patch.lastMessagePreview ?? null,
      patch.searchResults !== undefined,
      patch.searchResults === undefined
        ? null
        : JSON.stringify(patch.searchResults),
      patch.titleIsCustom ?? null,
      expectedStreamId ?? null,
      onlyWhenNotActive,
    ],
  );
  return row ? toRecord(row) : null;
}

export async function deleteConversation(resourceId: string, id: string) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<{ id: string }>(
    "DELETE FROM mastra_agent.agent_conversations WHERE id = $1 AND resource_id = $2 RETURNING id",
    [id, resourceId],
  );
  if (!row) return false;
  await patentMemory.deleteThread(id).catch(() => undefined);
  return true;
}

export async function getConversationMessages(resourceId: string, id: string) {
  const conversation = await getConversation(resourceId, id);
  if (!conversation) return null;
  const thread = await patentMemory.getThreadById({ threadId: id });
  const result = thread
    ? await patentMemory.recall({
        threadId: id,
        resourceId,
        perPage: 100,
        page: 0,
      })
    : { messages: [] };
  const rows = await mastraStore.db.any<{
    message_id: string;
    result: RagResult;
    turn_number: string | null;
  }>(
    `SELECT s.message_id, s.result, s.turn_number FROM mastra_agent.qa_message_sources s
     JOIN mastra_agent.agent_conversations c ON c.id = s.conversation_id
     WHERE c.id = $1 AND c.resource_id = $2 AND c.expires_at >= NOW()
     ORDER BY s.turn_number ASC NULLS FIRST, s.message_id`,
    [id, resourceId],
  );
  if (conversation.type === "qa") {
    const patents = rows.flatMap((row) => [
      ...(row.result.patents || []), ...(row.result.retrievedPatents || []),
    ]);
    const missing = patents.filter((patent) => patent.appDate === undefined);
    if (missing.length) {
      try {
        const dates = await getPatentApplicationDates(missing.map((patent) => patent.id));
        for (const patent of missing) {
          const date = dates.get(patent.id);
          if (date !== undefined) patent.appDate = date;
        }
      } catch (error) {
        // 日期补齐失败不影响历史对话读取，不以其他类型日期代替申请日。
        console.error("补齐问答引用申请日失败", error);
      }
    }
  }
  const displayMessages =
    conversation.type === "qa"
      ? publicQaMessages(
          result.messages,
          new Set(rows.map((row) => row.message_id)),
          rows.flatMap((row) => row.result.patents || []),
        )
      : result.messages;
  const ragSources = restoreCitationSources(
    displayMessages,
    Object.fromEntries(
      rows.map((row) => [
        row.message_id,
        {
          ...row.result,
          ...(row.turn_number ? { turnNumber: Number(row.turn_number) } : {}),
        },
      ]),
    ),
  );
  return {
    conversation,
    messages:
      conversation.type === "search"
        ? result.messages.filter((message) => !isInternalSearchMessage(message))
        : displayMessages,
    searchResults: conversation.searchResults,
    ragSources,
    evidenceTurns: rows.map((row) =>
      summarizeEvidenceTurn(
        row.message_id,
        row.turn_number ? Number(row.turn_number) : null,
        ragSources[row.message_id] || row.result,
      ),
    ),
  };
}

export async function saveQaSources(
  resourceId: string,
  conversationId: string,
  messageId: string,
  result: RagResult,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<{ turn_number: string }>(
    `WITH owned AS (
       UPDATE mastra_agent.agent_conversations SET qa_turn_counter = qa_turn_counter + 1
       WHERE id = $1 AND resource_id = $2 AND expires_at >= NOW()
       RETURNING id, qa_turn_counter
     )
     INSERT INTO mastra_agent.qa_message_sources (conversation_id, message_id, result, turn_number)
     SELECT owned.id, $3, $4::jsonb, owned.qa_turn_counter
     FROM owned
     ON CONFLICT (conversation_id, message_id) DO UPDATE SET result = EXCLUDED.result,
       turn_number = COALESCE(qa_message_sources.turn_number, EXCLUDED.turn_number)
     RETURNING turn_number`,
    [conversationId, resourceId, messageId, JSON.stringify(result)],
  );
  if (row) result.turnNumber = Number(row.turn_number);
}

/** 只替换本会话助手消息的正文，保留工具调用和其他元数据。 */
export async function saveQaAnswerCorrection(
  resourceId: string,
  conversationId: string,
  messageId: string,
  answer: string,
) {
  if (!(await getConversation(resourceId, conversationId))) return;
  const store = await mastraStore.getStore("memory");
  if (!store) return;
  const found = await store.listMessagesById({ messageIds: [messageId] });
  const message = found.messages.find(
    (item) =>
      item.id === messageId &&
      item.threadId === conversationId &&
      (!item.resourceId || item.resourceId === resourceId) &&
      item.role === "assistant",
  );
  if (!message) return;
  const content =
    typeof message.content === "string"
      ? { format: 2 as const, parts: [] }
      : message.content;
  await patentMemory.updateMessages({
    messages: [
      {
        id: messageId,
        content: {
          ...content,
          parts: [
            ...(content.parts || []).filter((part) => part.type !== "text"),
            { type: "text", text: answer },
          ],
        },
      },
    ],
  });
}

export async function listQaEvidenceTurns(
  resourceId: string,
  conversationId: string,
  beforeTurn?: number,
  beforeMessageId?: string,
) {
  await ensureTables();
  const rows = await mastraStore.db.any<{
    message_id: string;
    turn_number: string | null;
    result: RagResult;
  }>(
    `SELECT s.message_id, s.turn_number, s.result FROM mastra_agent.qa_message_sources s
     JOIN mastra_agent.agent_conversations c ON c.id = s.conversation_id
     WHERE c.id = $1 AND c.resource_id = $2 AND c.expires_at >= NOW()
       AND ($3::bigint IS NULL OR s.turn_number < $3 OR s.turn_number IS NULL)
       AND ($4::text IS NULL OR (s.turn_number IS NULL AND s.message_id < $4))
     ORDER BY s.turn_number DESC NULLS LAST, s.message_id DESC LIMIT 10`,
    [conversationId, resourceId, beforeTurn ?? null, beforeMessageId ?? null],
  );
  return rows.map((row) =>
    summarizeEvidenceTurn(
      row.message_id,
      row.turn_number ? Number(row.turn_number) : null,
      row.result,
    ),
  );
}

export async function readQaEvidenceTurn(
  resourceId: string,
  conversationId: string,
  input: QaEvidenceRecall,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<{
    message_id: string;
    turn_number: string | null;
    result: RagResult;
  }>(
    `SELECT s.message_id, s.turn_number, s.result FROM mastra_agent.qa_message_sources s
     JOIN mastra_agent.agent_conversations c ON c.id = s.conversation_id
     WHERE c.id = $1 AND c.resource_id = $2 AND c.expires_at >= NOW()
       AND (($3::bigint IS NOT NULL AND s.turn_number = $3) OR ($4::text IS NOT NULL AND s.message_id = $4))`,
    [
      conversationId,
      resourceId,
      input.turnNumber ?? null,
      input.messageId ?? null,
    ],
  );
  return row
    ? {
        ...summarizeEvidenceTurn(
          row.message_id,
          row.turn_number ? Number(row.turn_number) : null,
          row.result,
        ),
        result: row.result,
      }
    : null;
}
