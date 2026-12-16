import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import { mastraStore } from "@/infrastructure/database/mastra-store";
import {
  ensureConversationStorage,
  createConversation,
  updateConversation,
} from "@/modules/conversations/server/service";
import {
  runCancellableOperation,
  assertOperationActive,
  cancelOperation,
  OperationCancelledError,
} from "@/infrastructure/operations/cancellation";
import {
  PATENT_JOB_TIMEOUT_MS,
  PATENT_JOB_CONCURRENCY,
  type AnalysisEntry,
  type AnalysisJobView,
} from "@/modules/patents/contracts/analysis-job";
import {
  parsePatentContent,
  patentParseRequestSchema,
  summarizePatentAnalyses,
  type PatentParseInput,
  type PatentFigureInput,
  type PatentAnalysisSummary,
} from "./services/parse/service";
import { extractDisclosureMaterial } from "@/modules/disclosure/server/material-parser";
import { searchPatents } from "@/modules/patent-search/server/services/patent-search/service";
import { getPatentComparisonMaterials } from "./repository";
import { formatPublicationNumber } from "../domain/patent-number";
import {
  storedText,
  splitExportClaims,
  descriptionParagraphs,
} from "./export/model";
import { runAnalysisPool } from "./analysis-job-pool";

export type JobPayload = {
  name: string;
  number?: string;
  document?: string;
  figures?: PatentFigureInput[];
};
type Prepared = {
  input: PatentParseInput;
  publicationNumber?: string;
  figures: PatentFigureInput[];
  imageOnly?: boolean;
};
type JobRow = {
  id: string;
  owner: string;
  conversation_id: string;
  status: AnalysisJobView["status"];
  stage: string;
  error: string | null;
  run_id: string | null;
  deadline: string | null;
  custom_focus: string;
  summary: PatentAnalysisSummary | null;
};
type ItemRow = {
  position: number;
  name: string;
  payload: JobPayload;
  prepared: Prepared | null;
  analysis: AnalysisEntry | null;
  stage: string;
  error: string | null;
};
let ready: Promise<void> | undefined;
async function ensureJobs() {
  await ensureConversationStorage();
  ready ||= mastraStore.db
    .none(
      `CREATE TABLE IF NOT EXISTS mastra_agent.patent_analysis_jobs (
    id UUID PRIMARY KEY, owner TEXT NOT NULL, conversation_id UUID NOT NULL REFERENCES mastra_agent.agent_conversations(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued', stage TEXT NOT NULL DEFAULT '等待处理', custom_focus TEXT NOT NULL DEFAULT '',
    error TEXT, run_id UUID, deadline TIMESTAMPTZ, summary JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS mastra_agent.patent_analysis_job_items (
    job_id UUID NOT NULL REFERENCES mastra_agent.patent_analysis_jobs(id) ON DELETE CASCADE, position INTEGER NOT NULL,
    name TEXT NOT NULL, payload JSONB NOT NULL, prepared JSONB, analysis JSONB, stage TEXT NOT NULL DEFAULT '等待处理', error TEXT,
    PRIMARY KEY(job_id, position)
  ); CREATE INDEX IF NOT EXISTS patent_analysis_jobs_owner_idx ON mastra_agent.patent_analysis_jobs(owner, created_at DESC);`,
    )
    .then(() => undefined)
    .catch((error) => {
      ready = undefined;
      throw error;
    });
  await ready;
}
async function row(owner: string, id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  await ensureJobs();
  // 进程中断或跨实例无法取消时，通过租约回收；保留所有已完成检查点。
  await mastraStore.db.none(
    `UPDATE mastra_agent.patent_analysis_jobs SET status='timed_out', stage='本轮已超过5分钟', error='已保留完成进度，请继续未完成任务' WHERE id=$1 AND owner=$2 AND status='running' AND deadline < NOW()`,
    [id, owner],
  );
  return mastraStore.db.oneOrNone<JobRow>(
    `SELECT j.* FROM mastra_agent.patent_analysis_jobs j JOIN mastra_agent.agent_conversations c ON c.id=j.conversation_id WHERE j.id=$1 AND j.owner=$2 AND c.expires_at>NOW()`,
    [id, owner],
  );
}
async function items(id: string) {
  return mastraStore.db.any<ItemRow>(
    `SELECT * FROM mastra_agent.patent_analysis_job_items WHERE job_id=$1 ORDER BY position`,
    [id],
  );
}

function analysisName(entry: ItemRow, prepared = entry.prepared) {
  if (!entry.payload.number) return entry.name;
  if (prepared?.publicationNumber) return prepared.publicationNumber;
  // 旧任务只在已保存的著录信息中记录了文献类型。
  const kind = prepared?.input.bibliographicData.match(
    /^公开号：[^；]+；类型：([A-Z]\d?)；/i,
  )?.[1];
  return formatPublicationNumber({ docNumber: entry.payload.number, kind });
}

export async function getAnalysisJob(
  owner: string,
  id: string,
): Promise<AnalysisJobView | null> {
  const job = await row(owner, id);
  if (!job) return null;
  const entries = await items(id);
  return {
    id,
    conversationId: job.conversation_id,
    status: job.status,
    stage: job.stage,
    error: job.error,
    deadline: job.deadline,
    completed: entries.filter((entry) => entry.analysis).length,
    total: entries.length,
    items: entries.map((entry) => ({
      name: analysisName(entry),
      stage:
        !entry.analysis && !["queued", "running"].includes(job.status)
          ? "未完成（可继续）"
          : entry.stage,
      error: entry.error,
    })),
    data: {
      analyses: entries.flatMap((entry) => {
        if (!entry.analysis) return [];
        if (!entry.payload.number) return [entry.analysis];
        return [{ ...entry.analysis, fileName: analysisName(entry) }];
      }),
      ...(job.summary ? { summary: job.summary } : {}),
    },
  };
}
export function scheduleAnalysisJob(owner: string, id: string) {
  after(async () => {
    try {
      await runAnalysisJob(owner, id);
    } catch (error) {
      console.error("启动专利后台任务失败", { id, error });
    }
  });
}
export async function createAnalysisJob(
  owner: string,
  payloads: JobPayload[],
  focus = "",
) {
  await ensureJobs();
  const id = randomUUID();
  const title =
    `${payloads[0].name}${payloads.length > 1 ? `等${payloads.length}篇专利` : ""}`.slice(
      0,
      80,
    );
  const conversation = await createConversation(owner, "analysis", title);
  await mastraStore.db.none(
    `WITH created AS (INSERT INTO mastra_agent.patent_analysis_jobs(id,owner,conversation_id,custom_focus) VALUES($1,$2,$3,$4) RETURNING id)
    INSERT INTO mastra_agent.patent_analysis_job_items(job_id,position,name,payload)
    SELECT created.id, (item.ordinality - 1)::int, item.value->>'name', item.value FROM created, jsonb_array_elements($5::jsonb) WITH ORDINALITY AS item(value,ordinality)`,
    [id, owner, conversation.id, focus, JSON.stringify(payloads)],
  );
  await updateConversation(owner, conversation.id, {
    status: "processing",
    searchResults: { analysisJobId: id },
    lastMessagePreview: "专利解析任务已提交",
  });
  scheduleAnalysisJob(owner, id);
  return (await getAnalysisJob(owner, id))!;
}
export async function retryAnalysisJob(owner: string, id: string) {
  if (!(await row(owner, id))) return null;
  await mastraStore.db.none(
    `UPDATE mastra_agent.patent_analysis_jobs SET status='queued',stage='等待继续处理',error=NULL WHERE id=$1 AND owner=$2 AND status IN ('failed','timed_out','cancelled')`,
    [id, owner],
  );
  scheduleAnalysisJob(owner, id);
  return getAnalysisJob(owner, id);
}
export async function cancelAnalysisJob(owner: string, id: string) {
  const job = await row(owner, id);
  if (!job) return null;
  await mastraStore.db.none(
    `UPDATE mastra_agent.patent_analysis_jobs SET status='cancelled', stage='已取消，完成进度已保留' WHERE id=$1 AND owner=$2 AND status IN ('queued','running')`,
    [id, owner],
  );
  if (job.run_id) await cancelOperation(owner, job.run_id);
  return getAnalysisJob(owner, id);
}
async function prepare(owner: string, payload: JobPayload): Promise<Prepared> {
  if (payload.number) {
    const found = await searchPatents({
      docNumber: payload.number,
      limit: 2,
      includeTotal: false,
      timeoutMs: 10000,
    });
    if (found.items.length !== 1)
      throw new Error(
        found.items.length
          ? "匹配多篇文献，请补全文献类型后缀"
          : "数据库未收录该公开号",
      );
    const patent = found.items[0];
    const publicationNumber = formatPublicationNumber(patent);
    const material = (
      await getPatentComparisonMaterials([patent.id], 10000)
    ).get(patent.id);
    return {
      publicationNumber,
      input: patentParseRequestSchema.parse({
        bibliographicData: `公开号：${publicationNumber}；类型：${patent.kind}；申请人：${patent.applicant}；IPC：${patent.ipcCodes.join("、")}`,
        title: storedText(patent.title),
        abstract: storedText(patent.abstract),
        claims: splitExportClaims(material?.claims || "").join("\n"),
        description: descriptionParagraphs(material?.description || "")
          .map((part) => `${part.heading || ""}\n${part.text}`)
          .join("\n"),
        drawings: storedText(material?.drawings || ""),
      }),
      figures: [],
    };
  }
  if (payload.document) {
    const text = await extractDisclosureMaterial({
      fileName: payload.name,
      buffer: Buffer.from(payload.document, "base64"),
      cacheScope: owner,
    });
    return {
      input: patentParseRequestSchema.parse({
        bibliographicData: `文件名：${payload.name}`,
        description: text,
      }),
      figures: payload.figures || [],
    };
  }
  return {
    input: {
      bibliographicData: "",
      title: "",
      abstract: "",
      claims: "",
      description: "",
      drawings: "",
    },
    figures: payload.figures || [],
    imageOnly: true,
  };
}
function safeError(error: unknown) {
  if (error instanceof OperationCancelledError)
    return error.timedOut
      ? "本轮处理超过5分钟，已保留完成进度"
      : "任务已取消，已保留完成进度";
  if (error instanceof z.ZodError)
    return "可读取正文不足或格式异常，请检查材料";
  if (error instanceof Error && /未收录|多篇文献/.test(error.message))
    return error.message;
  return "本阶段处理失败，已保留完成进度，可继续重试";
}
export async function runAnalysisJob(owner: string, id: string) {
  await ensureJobs();
  const runId = randomUUID();
  const job = await mastraStore.db.oneOrNone<JobRow>(
    `UPDATE mastra_agent.patent_analysis_jobs SET status='running',stage='解析专利（最多并行2篇）',run_id=$3,deadline=NOW()+INTERVAL '5 minutes',error=NULL WHERE id=$1 AND owner=$2 AND status='queued' RETURNING *`,
    [id, owner, runId],
  );
  if (!job) return;
  const writeItem = async (
    position: number,
    stage: string,
    prepared: Prepared | null,
    analysis: AnalysisEntry | null,
    error: string | null = null,
  ) => {
    assertOperationActive();
    const saved = await mastraStore.db.oneOrNone(
      `UPDATE mastra_agent.patent_analysis_job_items i SET stage=$4,prepared=COALESCE($5::jsonb,i.prepared),analysis=COALESCE($6::jsonb,i.analysis),error=$7 FROM mastra_agent.patent_analysis_jobs j WHERE i.job_id=j.id AND j.id=$1 AND j.owner=$2 AND j.run_id=$3 AND j.status='running' AND j.deadline>NOW() AND i.position=$8 RETURNING i.job_id`,
      [
        id,
        owner,
        runId,
        stage,
        prepared ? JSON.stringify(prepared) : null,
        analysis ? JSON.stringify(analysis) : null,
        error,
        position,
      ],
    );
    if (!saved) throw new OperationCancelledError();
  };
  try {
    await runCancellableOperation(
      owner,
      runId,
      async () => {
        await runAnalysisPool(
          await items(id),
          PATENT_JOB_CONCURRENCY,
          async (entry) => {
            assertOperationActive();
            if (entry.analysis) return;
            try {
              await writeItem(
                entry.position,
                entry.prepared ? "解析正文" : "读取材料",
                null,
                null,
              );
              const prepared =
                entry.prepared || (await prepare(owner, entry.payload));
              await writeItem(entry.position, "解析技术信息", prepared, null);
              const parsed = await parsePatentContent(
                prepared.input,
                prepared.figures,
                {
                  imageOnly: prepared.imageOnly,
                  customFocus: job.custom_focus,
                },
              );
              await writeItem(entry.position, "已完成", null, {
                fileName: analysisName(entry, prepared).slice(0, 240),
                ...parsed,
              });
            } catch (error) {
              assertOperationActive();
              console.error("专利后台单篇处理失败", {
                id,
                position: entry.position,
                error,
              });
              await writeItem(
                entry.position,
                "本篇失败",
                null,
                null,
                safeError(error),
              );
            }
          },
        );
        const entries = await items(id);
        if (entries.some((entry) => !entry.analysis))
          throw new Error("部分专利尚未完成");
        const analyses = entries.map((entry) => entry.analysis!);
        const canSummarize = await mastraStore.db.oneOrNone(
          `UPDATE mastra_agent.patent_analysis_jobs SET stage='生成综合研判并复核' WHERE id=$1 AND owner=$2 AND run_id=$3 AND status='running' AND deadline>NOW() RETURNING id`,
          [id, owner, runId],
        );
        if (!canSummarize) throw new OperationCancelledError();
        const summary =
          analyses.length > 1
            ? await summarizePatentAnalyses(
                analyses,
                entries.map((entry) => entry.prepared!.input),
                job.custom_focus,
              )
            : undefined;
        assertOperationActive();
        const completed = await mastraStore.db.oneOrNone(
          `UPDATE mastra_agent.patent_analysis_jobs SET status='completed',stage='解析完成',summary=$4::jsonb WHERE id=$1 AND owner=$2 AND run_id=$3 AND status='running' AND deadline>NOW() RETURNING id`,
          [id, owner, runId, summary ? JSON.stringify(summary) : null],
        );
        if (completed)
          await updateConversation(owner, job.conversation_id, {
            status: "completed",
            searchResults: {
              analysisJobId: id,
              analyses,
              ...(summary ? { summary } : {}),
            },
            lastMessagePreview: `已解析 ${analyses.length} 篇专利`,
          });
      },
      { timeoutMs: PATENT_JOB_TIMEOUT_MS },
    );
  } catch (error) {
    console.error("专利后台任务中断", { id, error });
    const status =
      error instanceof OperationCancelledError
        ? error.timedOut
          ? "timed_out"
          : "cancelled"
        : "failed";
    await mastraStore.db.none(
      `UPDATE mastra_agent.patent_analysis_jobs SET status=$4,stage='本轮已停止，可继续未完成阶段',error=$5 WHERE id=$1 AND owner=$2 AND run_id=$3 AND status='running'`,
      [id, owner, runId, status, safeError(error)],
    );
  }
}
