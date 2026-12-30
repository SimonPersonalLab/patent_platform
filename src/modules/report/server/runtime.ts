import { after } from "next/server";
import { reportWorkflowTimeoutMs, reportAnalysisIdleTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { randomUUID } from "node:crypto";
import { withPreparationCheckpointScope } from "@/infrastructure/ai/preparation-checkpoint";
import { withClassificationProgress } from "./classification-progress";
import { recordProcessError, recordProcessSnapshot, withProcessTrace } from "@/infrastructure/observability/process-trace";
import { assertOperationActive, onOperationCancel, operationSignal, OperationCancelledError, runCancellableOperation } from "@/infrastructure/operations/cancellation";
import type { ParsedDisclosure } from "@/modules/disclosure/server/services/disclosure-parse/service";
import { buildRetrievalPlan } from "@/modules/patent-search/server/services/retrieval-plan/service";
import { buildPatentSearchFormula } from "@/modules/patent-search/domain/formula-builder";
import { simplifyPatentFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { searchStrategyFieldsSchema, searchStrategySchema } from "../../patent-search/contracts/agent";
import type { SearchFormulaWorkflowOutput } from "../../patent-search/contracts/search-formula";
import { mastra } from "../../../bootstrap/mastra";
import {
  reportSuspendPayloadSchema,
  reportWorkflowContextSchema,
  type ReportWorkflowContext,
} from "../contracts";
import {
  createReportTask, restartReportTask,
  cancelReportExecution,
  renewReportLease,
  type ReportTaskRecord,
  updateReportTask,
} from "./task-service";

function getStepRecords(result: any) {
  return Object.values(result?.stepResults || result?.steps || {}) as Array<
    Record<string, unknown>
  >;
}

function extractContext(result: any): ReportWorkflowContext | undefined {
  const candidates: unknown[] = [];
  if (result?.result) candidates.push(result.result);
  for (const record of getStepRecords(result).reverse()) {
    candidates.push(record.output, record.payload);
  }
  for (const candidate of candidates) {
    const parsed = reportWorkflowContextSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return undefined;
}

function extractErrorMessage(result: any) {
  const candidates: unknown[] = [result?.error];
  for (const record of getStepRecords(result).reverse())
    candidates.push(record.error);
  for (const candidate of candidates) {
    if (candidate instanceof Error && candidate.message)
      return candidate.message;
    if (candidate && typeof candidate === "object") {
      const message = (candidate as Record<string, unknown>).message;
      if (typeof message === "string" && message.trim()) return message.trim();
    }
    if (typeof candidate === "string" && candidate.trim())
      return candidate.trim();
  }
  return "报告工作流执行失败";
}

function extractSuspendPayload(result: any) {
  const candidates: unknown[] = [result?.suspendPayload];
  for (const record of getStepRecords(result)) {
    candidates.push(record.suspendPayload);
  }
  for (const candidate of candidates) {
    const parsed = reportSuspendPayloadSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  throw new Error("工作流已暂停，但未取得有效的人工确认数据");
}

async function persistResult(
  task: ReportTaskRecord,
  resourceId: string,
  result: any,
  operationId: string,
) {
  const state = extractContext(result) || task.state || undefined;
  if (result.status === "suspended") {
    const pendingApproval = extractSuspendPayload(result);
    return updateReportTask(
      resourceId,
      task.id,
      {
        status: "awaiting_approval",
        currentStage: pendingApproval.kind,
        state,
        pendingApproval,
        errorMessage: null,
      },
      operationId,
    );
  }
  if (result.status === "success") {
    return updateReportTask(
      resourceId,
      task.id,
      {
        status: state?.status || "completed",
        currentStage: state?.status === "cancelled" ? "cancelled" : "completed",
        state,
        pendingApproval: null,
        errorMessage: null,
      },
      operationId,
    );
  }
  return updateReportTask(
    resourceId,
    task.id,
    {
      status: "failed",
      currentStage: "failed",
      state,
      pendingApproval: null,
      errorMessage: extractErrorMessage(result),
    },
    operationId,
  );
}

function scheduleReportWorkflow(
  task: ReportTaskRecord,
  resourceId: string,
  execute: () => Promise<any>,
  restoreOnFailure?: ReportTaskRecord,
  restoreOnCancel?: ReportTaskRecord,
) {
  const operationId = task.operationId;
  if (!operationId) throw new Error("报告任务缺少执行租约");
  const priorApproval = (restoreOnCancel || restoreOnFailure)?.pendingApproval?.kind;
  const analysis = ["document-selection", "classification-review"].includes(priorApproval || "") ||
    ["document-selection", "classification-review"].includes(task.state?.returnTo || "") ||
    (task.state?.selectedPatentIds?.length || 0) > 0 ||
    (task.state?.uploadedReferences?.length || 0) > 0 ||
    (task.currentStage || "").startsWith("classification:");
  // 文献数和模型响应时间都不固定；整批分析不使用累计截止点。
  const timeoutMs = analysis ? null : reportWorkflowTimeoutMs();
  const idleTimeoutMs = analysis ? reportAnalysisIdleTimeoutMs() : undefined;
  // 先返回任务给前端轮询，模型执行由 Next 的请求后生命周期托管。
  after(async () => { await withProcessTrace("report-background-workflow", async () => withPreparationCheckpointScope(`report:${resourceId}:${task.id}`, async () => {
    recordProcessSnapshot(analysis ? "report.background_budget.analysis" : "report.background_budget.standard", {
      timeoutMs: idleTimeoutMs ?? timeoutMs ?? undefined,
      itemCount: task.state?.selectedPatentIds?.length || 0,
    });
    let renewing = false;
    const leaseTimer = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void renewReportLease(resourceId, task.id, operationId)
        .catch((error) => console.error("Renew report lease failed", error))
        .finally(() => {
          renewing = false;
        });
    }, 30_000);
    try {
      if (!(await renewReportLease(resourceId, task.id, operationId))) return new Response(null, { status: 409 });
      const result = await runCancellableOperation(resourceId, operationId, async () => {
        const signal = operationSignal();
        await onOperationCancel(async () => {
          clearInterval(leaseTimer);
          const reason = signal?.reason;
          const timedOut = reason instanceof OperationCancelledError && reason.timedOut;
          await cancelReportExecution(resourceId, task.id, operationId, restoreOnCancel || restoreOnFailure,
            timedOut && analysis
              ? `文献分析等待超时（连续${idleTimeoutMs! / 1000}秒无阶段进展），已停止。候选文献已保留；重新分析时复用已通过校验的有效阶段。`
              : timedOut ? reason.message : undefined);
        });
        const output = await withClassificationProgress(async progress => {
          assertOperationActive();
          await updateReportTask(resourceId, task.id, {
            status: "active",
            currentStage: `classification:${progress.phase}:${progress.completed}:${progress.total}:${progress.failed}`,
          }, operationId);
        }, execute);
        assertOperationActive();
        return output;
      }, { timeoutMs, idleTimeoutMs });
      if (
        restoreOnFailure &&
        result.status !== "suspended" &&
        result.status !== "success"
      )
        throw new Error(extractErrorMessage(result));
      await persistResult(task, resourceId, result, operationId);
    } catch (error) {
      recordProcessError("report.background_workflow", error);
      await updateReportTask(
        resourceId,
        task.id,
        restoreOnFailure
          ? {
              status: restoreOnFailure.status,
              currentStage: restoreOnFailure.currentStage,
              state: restoreOnFailure.state,
              pendingApproval: restoreOnFailure.pendingApproval,
              workflowRunId: restoreOnFailure.workflowRunId,
              errorMessage: "补充文献分析未完成，原有结果已保留，请重试。",
            }
          : {
              status: "failed",
              currentStage: "failed",
              state: task.state,
              pendingApproval: null,
              errorMessage:
                error instanceof Error ? error.message : "报告工作流执行失败",
            },
        operationId,
      );
      console.error("Report background workflow failed", error);
      return new Response(null, { status: 500 });
    } finally {
      clearInterval(leaseTimer);
    }
    return new Response(null, { status: 204 });
  })); });
}

export async function startReportWorkflow(input: {
  task: ReportTaskRecord;
  resourceId: string;
  disclosure: ParsedDisclosure;
  initialRetrievalPlan?: ReportWorkflowContext["retrievalPlan"];
  manualSearch?: ReportWorkflowContext["manualSearch"];
  keywordPlan?: ReportWorkflowContext["keywordPlan"];
  directReferences?: Required<Pick<ReportWorkflowContext, "selectedPatentIds" | "searchResult" | "uploadedReferences">>;
  initialStrategy?: SearchFormulaWorkflowOutput["strategy"] & {
    ipcDescriptions?: Record<string, string>;
  };
}) {
  const operationId = input.task.operationId;
  if (!operationId) throw new Error("报告任务缺少执行租约");
  const strategy = input.initialStrategy
    ? (input.initialRetrievalPlan?.mode === "feature-semantic" ? searchStrategyFieldsSchema : searchStrategySchema).parse({
        topic: (
          (input.initialRetrievalPlan?.mode === "feature-semantic" && input.initialStrategy.topic) ||
          input.disclosure.inventionName ||
          input.disclosure.technicalSolution ||
          input.disclosure.technicalField
        ).slice(0, 300),
        keywords: input.initialStrategy.keywords,
        ipcCodes: input.initialStrategy.ipcCodes,
        sortBy: "relevance",
        limit: 20,
        explanation: input.initialStrategy.rationale,
        warnings: input.initialStrategy.warnings,
      })
    : undefined;
  const initialState = reportWorkflowContextSchema.parse({
    reportId: input.task.id,
    status: "active",
    disclosure: input.disclosure,
    ...(input.directReferences ? {
      ...input.directReferences, directReport: true, returnTo: "classification-review",
      retrievalRounds: [], candidateScreening: input.directReferences.searchResult.items.map(({ id }) =>
        ({ id, proceed: true, reason: "用户指定公开号", matchedFeatureIds: [] })),
    } : {}),
    ...(input.manualSearch ? {
      manualSearch: input.manualSearch,
      retrievalPlan: input.initialRetrievalPlan,
      ...(input.keywordPlan ? { keywordPlan: input.keywordPlan } : { returnTo: "document-selection" }),
      generatedFormula: input.manualSearch.formula || "",
    } : {}),
    ...(strategy && input.initialStrategy
      ? {
          strategy,
          ipcDescriptions: input.initialStrategy.ipcDescriptions,
          generatedFormula: input.initialRetrievalPlan?.mode === "feature-semantic" ? simplifyPatentFormula(
            input.initialRetrievalPlan.routes.filter(route => route.formula).map(route => `(${route.formula})`).join(" OR "),
          ) : buildPatentSearchFormula(
            strategy.keywords,
            strategy.ipcCodes,
            input.initialStrategy.keywordGroups,
          ),
          retrievalPlan: input.initialRetrievalPlan || buildRetrievalPlan(input.disclosure, strategy),
        }
      : {}),
  });
  const initializedTask = await updateReportTask(
    input.resourceId,
    input.task.id,
    {
      status: "active",
      currentStage: input.directReferences ? "classify-report-documents" : input.manualSearch && !input.keywordPlan ? "search-report-patents" : "prepare-report-strategy",
      state: initialState,
      pendingApproval: null,
      errorMessage: null,
    },
    operationId,
  );
  if (!initializedTask) throw new Error("报告任务已过期或已更新");
  scheduleReportWorkflow(initializedTask, input.resourceId, async () => {
    const workflow = mastra.getWorkflow("reportWorkflow");
    const run = await workflow.createRun({
      runId: input.task.workflowRunId,
      resourceId: input.resourceId,
    });
    return run.start({
      inputData: initialState,
    });
  });
  return initializedTask;
}

export async function resumeReportWorkflow(input: {
  task: ReportTaskRecord;
  resourceId: string;
  step: string;
  resumeData: unknown;
  restoreOnCancel?: ReportTaskRecord;
}) {
  scheduleReportWorkflow(input.task, input.resourceId, async () => {
    const workflow = mastra.getWorkflow("reportWorkflow");
    const previous = input.restoreOnCancel;
    if (previous?.state && previous.pendingApproval && /取消|超时/.test(previous.errorMessage || "")) {
      // 旧工作流可能仍在等待不响应取消的SDK。使用新run恢复审批快照，不复用旧run。
      const runId = randomUUID();
      const owned = await updateReportTask(input.resourceId, input.task.id, {
        status: "active", currentStage: previous.pendingApproval.kind, workflowRunId: runId,
        state: previous.state, errorMessage: null,
      }, input.task.operationId!);
      if (!owned) throw new Error("报告任务已更新，请刷新后重试");
      const fresh = await workflow.createRun({ runId, resourceId: input.resourceId });
      const rebuilt = await fresh.start({ inputData: {
        ...previous.state, status: "active", returnTo: previous.pendingApproval.kind,
      }});
      assertOperationActive();
      if (rebuilt.status !== "suspended" || extractSuspendPayload(rebuilt).kind !== previous.pendingApproval.kind)
        throw new Error("未能恢复取消前的确认步骤，请返回上一步重试");
      return fresh.resume({ step: input.step, resumeData: input.resumeData });
    }
    const run = await workflow.createRun({
      runId: input.task.workflowRunId,
      resourceId: input.resourceId,
    });
    return run.resume({
      step: input.step,
      resumeData: input.resumeData,
    });
  }, undefined, input.restoreOnCancel);
  return input.task;
}

export async function restartReportWorkflow(input: {
  task: ReportTaskRecord;
  resourceId: string;
  state: ReportWorkflowContext;
  restoreOnFailure?: ReportTaskRecord;
}) {
  const task = await restartReportTask(
    input.resourceId,
    input.task.id,
    input.state,
    input.task,
  );
  if (!task) throw new Error("报告任务不存在或已过期");
  scheduleReportWorkflow(
    task,
    input.resourceId,
    async () => {
      const workflow = mastra.getWorkflow("reportWorkflow");
      const run = await workflow.createRun({
        runId: task.workflowRunId,
        resourceId: input.resourceId,
      });
      return run.start({ inputData: input.state });
    },
    input.restoreOnFailure,
  );
  return task;
}

/** 只有用户主动重新计算才从可信的旧任务派生新运行。原任务仍可用于查看和导出。 */
export async function runFromReportSnapshot(
  source: ReportTaskRecord, resourceId: string, state: ReportWorkflowContext,
  approval?: { step: string; data: unknown },
) {
  const task = await createReportTask(resourceId, source.conversationId, true);
  const inputData = reportWorkflowContextSchema.parse({ ...state, reportId: task.id, status: "active" });
  const active = await updateReportTask(resourceId, task.id, {
    status: "active", currentStage: approval ? inputData.returnTo! : "classify-report-documents",
    state: inputData, pendingApproval: null,
  }, task.operationId!);
  if (!active) throw new Error("报告任务已过期或已更新");
  scheduleReportWorkflow(active, resourceId, async () => {
    const run = await mastra.getWorkflow("reportWorkflow").createRun({ runId: task.workflowRunId, resourceId });
    const ready = await run.start({ inputData });
    if (!approval) return ready;
    assertOperationActive();
    if (ready.status !== "suspended" || extractSuspendPayload(ready).kind !== inputData.returnTo)
      throw new Error("无法恢复原报告步骤，原有内容已保留");
    return run.resume({ step: approval.step, resumeData: { decision: "approve", data: approval.data } });
  });
  return active;
}
