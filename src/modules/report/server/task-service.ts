import { randomUUID } from "node:crypto";
import {
  ensureMastraStore,
  mastraStore,
} from "../../../infrastructure/database/mastra-store";
import type { ReportSuspendPayload, ReportWorkflowContext } from "../contracts";
import { reportEvaluationDraftSchema, type ReportEvaluationDraftData } from "../domain/evaluation-confirmation";

export interface ReportTaskRecord {
  id: string;
  conversationId: string;
  resourceId: string;
  workflowRunId: string;
  operationId: string | null;
  status: string;
  currentStage: string;
  state: ReportWorkflowContext | null;
  pendingApproval: ReportSuspendPayload | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

let tablesReady: Promise<void> | undefined;

async function ensureTables() {
  await ensureMastraStore();
  if (!tablesReady) {
    tablesReady = mastraStore.db
      .none(
        `
      ALTER TABLE mastra_agent.agent_conversations ADD COLUMN IF NOT EXISTS report_last_activity_at TIMESTAMPTZ;
      UPDATE mastra_agent.agent_conversations SET report_last_activity_at = NOW(), expires_at = NOW() + INTERVAL '10 days'
        WHERE type = 'report' AND report_last_activity_at IS NULL;
      CREATE TABLE IF NOT EXISTS mastra_agent.report_tasks (
        id UUID PRIMARY KEY,
        conversation_id UUID NOT NULL REFERENCES mastra_agent.agent_conversations(id) ON DELETE CASCADE,
        resource_id TEXT NOT NULL,
        workflow_run_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'active',
        current_stage TEXT NOT NULL DEFAULT 'initializing',
        state JSONB,
        pending_approval JSONB,
        error_message TEXT,
        operation_id UUID,
        lease_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS report_tasks_resource_updated_idx
        ON mastra_agent.report_tasks(resource_id, updated_at DESC);
      ALTER TABLE mastra_agent.report_tasks
        ADD COLUMN IF NOT EXISTS error_message TEXT;
      ALTER TABLE mastra_agent.report_tasks
        ADD COLUMN IF NOT EXISTS operation_id UUID,
        ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
      ALTER TABLE mastra_agent.report_tasks ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE mastra_agent.report_tasks ADD COLUMN IF NOT EXISTS report_only BOOLEAN NOT NULL DEFAULT FALSE;
      CREATE INDEX IF NOT EXISTS report_tasks_conversation_created_idx
        ON mastra_agent.report_tasks(conversation_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS mastra_agent.report_workspaces (
        conversation_id UUID PRIMARY KEY REFERENCES mastra_agent.agent_conversations(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 0, draft JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mastra_agent.report_memory_cleanup (
        conversation_id UUID PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS mastra_agent.report_versions (
        task_id UUID NOT NULL REFERENCES mastra_agent.report_tasks(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        current_stage TEXT NOT NULL,
        state JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (task_id, version)
      );
      UPDATE mastra_agent.report_tasks t SET expires_at = c.expires_at
        FROM mastra_agent.agent_conversations c
        WHERE t.conversation_id = c.id AND c.type = 'report' AND t.expires_at <> c.expires_at;
    `,
      )
      .then(() => undefined)
      .catch((error) => {
        tablesReady = undefined;
        throw error;
      });
  }
  await tablesReady;
}

/** 到期且没有有效租约时级联删除报告任务；消息清理由持久队列重试。 */
export async function cleanupExpiredReportConversations() {
  await ensureTables();
  await mastraStore.db.none(`WITH removed AS (
    DELETE FROM mastra_agent.agent_conversations c
    WHERE c.type = 'report' AND c.expires_at < NOW()
      AND NOT EXISTS (SELECT 1 FROM mastra_agent.report_tasks t
        WHERE t.conversation_id = c.id AND t.status = 'active' AND t.lease_until >= NOW())
    RETURNING c.id
  ) INSERT INTO mastra_agent.report_memory_cleanup (conversation_id)
    SELECT id FROM removed ON CONFLICT DO NOTHING`);
  const rows = await mastraStore.db.any<{ conversation_id: string }>(
    "SELECT conversation_id FROM mastra_agent.report_memory_cleanup ORDER BY created_at LIMIT 100",
  );
  if (!rows.length) return;
  const { patentMemory } = await import("@/infrastructure/ai/memory");
  for (const row of rows) {
    try {
      await patentMemory.deleteThread(row.conversation_id);
      await mastraStore.db.none("DELETE FROM mastra_agent.report_memory_cleanup WHERE conversation_id = $1", [row.conversation_id]);
    } catch (error) {
      console.error("清理过期报告会话消息失败，将在下次重试", error);
    }
  }
}

/** 用户主动打开报告会话时续期，状态轮询与后台心跳不调用。 */
export async function touchReportConversation(resourceId: string, conversationId: string) {
  await ensureTables();
  return !!(await mastraStore.db.oneOrNone(`WITH activity AS (
    UPDATE mastra_agent.agent_conversations SET report_last_activity_at = NOW(),
        expires_at = NOW() + CASE WHEN type = 'report' THEN INTERVAL '10 days' ELSE INTERVAL '30 days' END
    WHERE id = $1 AND resource_id = $2 AND type IN ('report','search','search_formula') AND expires_at >= NOW()
    RETURNING id, expires_at
  ), tasks AS (
    UPDATE mastra_agent.report_tasks t SET expires_at = activity.expires_at
    FROM activity WHERE t.conversation_id = activity.id AND t.resource_id = $2 RETURNING t.id
  ) SELECT id FROM activity`, [conversationId, resourceId]));
}

export async function listReportVersions(resourceId: string, taskId: string) {
  await ensureTables();
  return mastraStore.db.any<{ version: number; current_stage: string; state: unknown; created_at: Date }>(
    `SELECT v.version, v.current_stage, v.state, v.created_at
       FROM mastra_agent.report_versions v JOIN mastra_agent.report_tasks t ON t.id = v.task_id
       WHERE t.id = $1 AND t.resource_id = $2 AND t.expires_at >= NOW()
       ORDER BY v.version DESC LIMIT 50`, [taskId, resourceId],
  );
}

function toRecord(row: Record<string, unknown>): ReportTaskRecord {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    resourceId: String(row.resource_id),
    workflowRunId: String(row.workflow_run_id),
    operationId: row.operation_id ? String(row.operation_id) : null,
    status: String(row.status),
    currentStage: String(row.current_stage),
    state: (row.state as ReportWorkflowContext | null) || null,
    pendingApproval:
      (row.pending_approval as ReportSuspendPayload | null) || null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

export async function createReportTask(
  resourceId: string,
  conversationId: string,
  reportOnly = false,
) {
  await ensureTables();
  const id = randomUUID();
  const workflowRunId = randomUUID();
  const row = await mastraStore.db.one<Record<string, unknown>>(
    `INSERT INTO mastra_agent.report_tasks
      (id, conversation_id, resource_id, workflow_run_id, operation_id, lease_until, expires_at, report_only)
     VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '4 minutes', NOW() + INTERVAL '10 days', $6) RETURNING *`,
    [id, conversationId, resourceId, workflowRunId, randomUUID(), reportOnly],
  );
  return toRecord(row);
}

async function recoverExpiredReportTasks(
  resourceId: string,
  id: string | null,
  conversationId: string | null,
) {
  // 兼容升级前没有租约的任务；保留已有状态，允许用户重新生成。
  await mastraStore.db.none(
    `UPDATE mastra_agent.report_tasks SET
       status = 'failed', current_stage = 'failed',
       error_message = '上次报告执行中断，请重新生成报告。',
       operation_id = NULL, lease_until = NULL, updated_at = NOW()
     WHERE resource_id = $1 AND ($2::uuid IS NULL OR id = $2)
       AND ($3::uuid IS NULL OR conversation_id = $3)
       AND status = 'active' AND expires_at >= NOW()
       AND COALESCE(lease_until, updated_at + INTERVAL '4 minutes') < NOW()`,
    [resourceId, id, conversationId],
  );
}

export async function getReportTask(resourceId: string, id: string) {
  await ensureTables();
  await recoverExpiredReportTasks(resourceId, id, null);
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `SELECT * FROM mastra_agent.report_tasks
     WHERE id = $1 AND resource_id = $2 AND (expires_at >= NOW() OR (status = 'active' AND lease_until >= NOW()))`,
    [id, resourceId],
  );
  return row ? toRecord(row) : null;
}

export async function searchRounds(resourceId: string, conversationId: string) {
  await ensureTables();
  return mastraStore.db.any(
    `SELECT id, created_at AS "createdAt", state->'searchResult'->'total' AS total,
       state->'manualSearch'->'exploration'->>'mode' AS mode,
       state->'searchResult' ? 'exploration' AS comparable,
       state->'manualSearch'->'exploration'->>'ipcPolicy' AS "ipcPolicy",
       state->'manualSearch'->'exploration'->>'ipc' AS ipc,
       state->'manualSearch'->'exploration'->'topK' AS "topK",
       state->'searchResult'->'exploration'->'counts' ? 'solution' AS solution,
       (state->'manualSearch') - ARRAY['exploration','formula','formulaLabels','topic','explanation'] AS filters,
       left(coalesce(nullif(state->'manualSearch'->>'formula',''),state->'manualSearch'->>'docNumber',
         nullif(state->'manualSearch'->'exploration'->>'semanticText',''), state->'manualSearch'->>'topic'), 130) AS summary
     FROM mastra_agent.report_tasks WHERE resource_id = $1 AND conversation_id = $2
       AND expires_at >= NOW() AND NOT report_only AND state ? 'searchResult'
       AND state ? 'manualSearch' AND NOT COALESCE((state->>'directReport')::boolean,false)
     ORDER BY created_at DESC LIMIT 100`, [resourceId, conversationId]);
}

export async function getReportTaskByConversation(
  resourceId: string,
  conversationId: string,
) {
  await ensureTables();
  await recoverExpiredReportTasks(resourceId, null, conversationId);
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `SELECT * FROM mastra_agent.report_tasks
     WHERE conversation_id = $1 AND resource_id = $2 AND (expires_at >= NOW() OR (status = 'active' AND lease_until >= NOW()))
     ORDER BY (status = 'active') DESC, updated_at DESC LIMIT 1`,
    [conversationId, resourceId],
  );
  return row ? toRecord(row) : null;
}

export async function updateReportTask(
  resourceId: string,
  id: string,
  patch: {
    status: string;
    currentStage: string;
    state?: ReportWorkflowContext | null;
    pendingApproval?: ReportSuspendPayload | null;
    errorMessage?: string | null;
    workflowRunId?: string;
  },
  expectedOperationId?: string,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `WITH updated AS (UPDATE mastra_agent.report_tasks SET
       status = $3,
       current_stage = $4,
       state = CASE WHEN $5 THEN $6::jsonb ELSE state END,
       pending_approval = $7::jsonb,
       error_message = CASE WHEN $8 THEN $9 ELSE error_message END,
       workflow_run_id = COALESCE($10, workflow_run_id),
       operation_id = CASE WHEN $3 = 'active' THEN operation_id ELSE NULL END,
       lease_until = CASE WHEN $3 = 'active' THEN NOW() + INTERVAL '4 minutes' ELSE NULL END,
       version = version + CASE WHEN $5 AND $6::jsonb IS NOT NULL THEN 1 ELSE 0 END,
       updated_at = NOW()
     WHERE id = $1 AND resource_id = $2 AND (expires_at >= NOW() OR (status = 'active' AND lease_until >= NOW()))
       AND ($11::uuid IS NULL OR (operation_id = $11 AND status = 'active' AND lease_until >= NOW()))
     RETURNING *), saved AS (
       INSERT INTO mastra_agent.report_versions (task_id, version, current_stage, state)
       SELECT u.id, u.version, u.current_stage, u.state FROM updated u WHERE $5 AND u.state IS NOT NULL
       RETURNING task_id
     ) SELECT * FROM updated`,
    [
      id,
      resourceId,
      patch.status,
      patch.currentStage,
      patch.state !== undefined,
      patch.state === undefined ? null : JSON.stringify(patch.state),
      JSON.stringify(patch.pendingApproval ?? null),
      patch.errorMessage !== undefined,
      patch.errorMessage ?? null,
      patch.workflowRunId ?? null,
      expectedOperationId ?? null,
    ],
  );
  return row ? toRecord(row) : null;
}

/** 在等待策略确认时保存已确认特征和生成的检索条件，避免覆盖并发修改。 */
export async function savePendingFeaturePlan(resourceId: string, task: ReportTaskRecord, plan: NonNullable<ReportWorkflowContext["retrievalPlan"]>, context = task.state) {
  await ensureTables();
  if (!context || !task.pendingApproval || task.pendingApproval.kind !== "strategy") return null;
  const state = { ...context, retrievalPlan: plan };
  const oldData = task.pendingApproval.data;
  const pendingData = oldData && typeof oldData === "object" && !Array.isArray(oldData) ? oldData : {};
  const pendingApproval = { ...task.pendingApproval, data: { ...pendingData, retrievalPlan: plan } };
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `WITH updated AS (
      UPDATE mastra_agent.report_tasks SET state = $5::jsonb, pending_approval = $6::jsonb,
        version = version + 1
      WHERE id = $1 AND resource_id = $2 AND status = 'awaiting_approval' AND expires_at >= NOW()
        AND state IS NOT DISTINCT FROM $3::jsonb AND pending_approval = $4::jsonb
      RETURNING *
    ), saved AS (
      INSERT INTO mastra_agent.report_versions (task_id, version, current_stage, state)
      SELECT id, version, current_stage, state FROM updated RETURNING task_id
    ) SELECT * FROM updated`,
    [task.id, resourceId, task.state === null ? null : JSON.stringify(task.state), JSON.stringify(task.pendingApproval), JSON.stringify(state), JSON.stringify(pendingApproval)],
  );
  return row ? toRecord(row) : null;
}

/** 评估表单自动保存进当前报告及版本记录，草稿不代表已确认或已评级。 */
export async function savePendingEvaluationDraft(resourceId: string, task: ReportTaskRecord, input: ReportEvaluationDraftData) {
  const draft = reportEvaluationDraftSchema.parse(input);
  if (!task.state || task.status !== "awaiting_approval" || task.pendingApproval?.kind !== "evaluation-input") return null;
  await ensureTables();
  const state = { ...task.state, evaluationDraft: draft };
  const oldData = task.pendingApproval.data;
  const data = oldData && typeof oldData === "object" && !Array.isArray(oldData) ? oldData : {};
  const pending = { ...task.pendingApproval, data: { ...data, evaluationDraft: draft } };
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `WITH updated AS (
      UPDATE mastra_agent.report_tasks SET state = $5::jsonb, pending_approval = $6::jsonb,
        version = version + 1, updated_at = NOW()
      WHERE id = $1 AND resource_id = $2 AND status = 'awaiting_approval' AND expires_at >= NOW()
        AND state IS NOT DISTINCT FROM $3::jsonb AND pending_approval = $4::jsonb
      RETURNING *
    ), saved AS (
      INSERT INTO mastra_agent.report_versions (task_id, version, current_stage, state)
      SELECT id, version, current_stage, state FROM updated RETURNING task_id
    ) SELECT * FROM updated`,
    [task.id, resourceId, JSON.stringify(task.state), JSON.stringify(task.pendingApproval), JSON.stringify(state), JSON.stringify(pending)],
  );
  return row ? toRecord(row) : null;
}

export async function restartReportTask(
  resourceId: string,
  id: string,
  state: ReportWorkflowContext,
  expectedTask?: ReportTaskRecord,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `WITH activity AS (
       UPDATE mastra_agent.agent_conversations c SET report_last_activity_at = NOW(),
         expires_at = NOW() + CASE WHEN c.type = 'report' THEN INTERVAL '10 days' ELSE INTERVAL '30 days' END
       WHERE c.id = (SELECT conversation_id FROM mastra_agent.report_tasks WHERE id = $1 AND resource_id = $2)
         AND c.resource_id = $2 AND c.type IN ('report','search','search_formula') AND c.expires_at >= NOW()
       RETURNING c.id, c.expires_at
     ) UPDATE mastra_agent.report_tasks AS t SET
       workflow_run_id = $3, status = 'active', current_stage = 'returning',
       state = $4::jsonb, pending_approval = NULL, error_message = NULL,
       operation_id = $5, lease_until = NOW() + INTERVAL '4 minutes',
       updated_at = NOW(), expires_at = activity.expires_at
     FROM activity WHERE t.id = $1 AND t.resource_id = $2 AND t.conversation_id = activity.id AND t.expires_at >= NOW()
       AND ($6::text IS NULL OR (workflow_run_id = $6 AND status = $7 AND operation_id IS NOT DISTINCT FROM $8::uuid))
     RETURNING t.*`,
    [
      id,
      resourceId,
      randomUUID(),
      JSON.stringify(state),
      randomUUID(),
      expectedTask?.workflowRunId ?? null,
      expectedTask?.status ?? null,
      expectedTask?.operationId ?? null,
    ],
  );
  return row ? toRecord(row) : null;
}

export async function claimReportApproval(
  resourceId: string,
  id: string,
  kind: string,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<Record<string, unknown>>(
    `WITH activity AS (
       UPDATE mastra_agent.agent_conversations c SET report_last_activity_at = NOW(),
         expires_at = NOW() + CASE WHEN c.type = 'report' THEN INTERVAL '10 days' ELSE INTERVAL '30 days' END
       WHERE c.id = (SELECT conversation_id FROM mastra_agent.report_tasks WHERE id = $1 AND resource_id = $2
         AND status = 'awaiting_approval' AND pending_approval->>'kind' = $3)
         AND c.resource_id = $2 AND c.type IN ('report','search','search_formula') AND c.expires_at >= NOW()
       RETURNING c.id, c.expires_at
     ) UPDATE mastra_agent.report_tasks AS t SET
       status = 'active',
       pending_approval = NULL,
       error_message = NULL,
       operation_id = $4,
       lease_until = NOW() + INTERVAL '4 minutes',
       updated_at = NOW(),
       expires_at = activity.expires_at
     FROM activity WHERE t.id = $1 AND t.conversation_id = activity.id
       AND resource_id = $2
       AND status = 'awaiting_approval'
       AND t.expires_at >= NOW()
       AND pending_approval->>'kind' = $3
     RETURNING t.*`,
    [id, resourceId, kind, randomUUID()],
  );
  return row ? toRecord(row) : null;
}

/** 每次执行使用独立操作编号，过期执行不能续租或覆盖新结果。 */
export async function renewReportLease(
  resourceId: string,
  id: string,
  operationId: string,
) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<{ id: string }>(
    `UPDATE mastra_agent.report_tasks SET lease_until = NOW() + INTERVAL '4 minutes'
     WHERE id = $1 AND resource_id = $2 AND operation_id = $3
       AND status = 'active' AND lease_until >= NOW()
     RETURNING id`,
    [id, resourceId, operationId],
  );
  return !!row;
}
/** 撤销匹配租约；恢复本次执行前的审批点，迟到执行无法再写入。 */
export async function cancelReportExecution(resourceId: string, id: string, operationId: string, previous?: ReportTaskRecord, reason = "本次处理已取消，已有内容保留。") {
  await ensureTables();
  await mastraStore.db.none(
    `UPDATE mastra_agent.report_tasks SET status=$4,current_stage=$5,state=COALESCE($6::jsonb,state),pending_approval=$7::jsonb,
       workflow_run_id=COALESCE($8,workflow_run_id),operation_id=NULL,lease_until=NULL,error_message=$9,updated_at=NOW()
     WHERE id=$1 AND resource_id=$2 AND operation_id=$3 AND status='active'`,
    [id,resourceId,operationId,previous?.status || 'cancelled',previous?.currentStage || 'cancelled',
      previous?.state ? JSON.stringify(previous.state) : null,previous?.pendingApproval ? JSON.stringify(previous.pendingApproval) : null,previous?.workflowRunId ?? null,reason],
  );
}

// 同一条历史可以有多次运行。按模块取最后成功的结果，不能用最近一次运行覆盖另外两个模块。
export async function loadReportWorkspace(resourceId: string, current: ReportTaskRecord) {
  await ensureTables();
  await touchReportConversation(resourceId, current.conversationId);
  const saved = await mastraStore.db.oneOrNone<{ revision: number; draft: import("../domain/workspace-draft").WorkspaceDraft }>(
    `SELECT w.revision, w.draft FROM mastra_agent.report_workspaces w
       JOIN mastra_agent.agent_conversations c ON c.id = w.conversation_id
       WHERE w.conversation_id = $1 AND c.resource_id = $2 AND c.expires_at >= NOW()`,
    [current.conversationId, resourceId],
  );
  const rows = await mastraStore.db.any<Record<string, unknown>>(
    `WITH ready AS (
      SELECT id, created_at, report_only,
        (state ? 'strategy' AND NOT state ? 'manualSearch') OR state ? 'keywordPlan' AS formula,
        state ? 'searchResult' AND NOT COALESCE((state->>'directReport')::boolean, false) AS searched,
        current_stage IN ('classification-review','evaluation-input','final-report','completed') OR status = 'completed' AS analyzed
      FROM mastra_agent.report_tasks WHERE conversation_id = $1 AND resource_id = $2
        AND expires_at >= NOW() AND status IN ('awaiting_approval','completed')
    ), chosen AS (
      (SELECT id, 'formula' AS role FROM ready WHERE formula AND NOT report_only ORDER BY created_at DESC LIMIT 1)
      UNION ALL (SELECT id, 'search' FROM ready WHERE searched AND NOT report_only ORDER BY created_at DESC LIMIT 1)
      UNION ALL (SELECT id, 'restoredSearch' FROM ready WHERE id::text = $4 AND searched)
      UNION ALL (SELECT id, 'report' FROM ready WHERE analyzed ORDER BY created_at DESC LIMIT 1)
      UNION ALL (SELECT id, 'materials' FROM ready WHERE id::text = $3)
    )
    SELECT t.*, r.roles FROM (SELECT id, array_agg(role) AS roles FROM chosen GROUP BY id) r
      JOIN mastra_agent.report_tasks t ON t.id = r.id`,
    [current.conversationId, resourceId, saved?.draft.report.sourceId ?? null, saved?.draft.search.id ?? null],
  );
  const roles: Record<string, string> = {};
  const tasks: ReportTaskRecord[] = [];
  for (const row of rows) {
    for (const role of row.roles as string[]) roles[role] = String(row.id);
    if (row.id !== current.id) tasks.push(toRecord(row));
  }
  return { tasks, roles, revision: saved?.revision ?? 0, draft: saved?.draft };
}

export async function saveReportWorkspace(resourceId: string, conversationId: string, revision: number,
  draft: import("../domain/workspace-draft").WorkspaceDraft) {
  await ensureTables();
  // 只接受本用户会话的草稿。版本检查防止另一个标签页的旧请求覆盖新内容。
  const row = await mastraStore.db.oneOrNone<{ revision: number }>(
    `INSERT INTO mastra_agent.report_workspaces AS w (conversation_id, revision, draft)
       SELECT id, 1, $4::jsonb FROM mastra_agent.agent_conversations
       WHERE id = $1 AND resource_id = $2 AND type IN ('report','search','search_formula') AND expires_at >= NOW()
         AND ($3 = 0 OR EXISTS (SELECT 1 FROM mastra_agent.report_workspaces WHERE conversation_id = $1))
       ON CONFLICT (conversation_id) DO UPDATE SET revision = w.revision + 1, draft = EXCLUDED.draft
       WHERE w.revision = $3 RETURNING revision`,
    [conversationId, resourceId, revision, JSON.stringify(draft)],
  );
  return row?.revision;
}

export async function reuseReportConversation(resourceId: string, conversationId: string) {
  await ensureTables();
  const row = await mastraStore.db.oneOrNone<{ id: string }>(
    `WITH activity AS (
      UPDATE mastra_agent.agent_conversations SET updated_at = NOW(), report_last_activity_at = NOW(),
        expires_at = NOW() + CASE WHEN type = 'report' THEN INTERVAL '10 days' ELSE INTERVAL '30 days' END
      WHERE id = $1 AND resource_id = $2 AND type IN ('report','search','search_formula') AND expires_at >= NOW()
      RETURNING id, expires_at
    ), refreshed AS (
      UPDATE mastra_agent.report_tasks t SET expires_at = activity.expires_at
      FROM activity WHERE t.conversation_id = activity.id AND t.resource_id = $2
    ) SELECT id FROM activity`,
    [conversationId, resourceId],
  );
  return row;
}
