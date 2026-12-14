"use client";
import { AlertMessage } from "@/shared/ui/alert";
import {
  isOperationAbort,
  useCancellableOperation,
} from "@/shared/hooks/use-cancellable-operation";
import type { AnalysisJobView } from "@/modules/patents/contracts/analysis-job";
import { parsePatentNumber } from "@/modules/patents/domain/patent-number";
import { Button } from "@/shared/ui/button";
import { WorkflowSteps } from "@/shared/ui/workflow-steps";

import { useEffect, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { WorkspaceHeader } from "@/modules/workspace/components/workspace-header";
import { PatentAnalysisForm, type AnalysisInput } from "./patent-analysis-form";
import {
  AnalysisWorkflow,
  type PatentAnalysisData,
  type PatentAnalysisSummaryData,
} from "@/modules/patents/components/analysis-workflow";

type AnalysisPayload = {
  analyses: PatentAnalysisData[];
  summary?: PatentAnalysisSummaryData;
};

const activeJobKey = "patent-analysis-active-job";

function clearActiveJob(id: string) {
  if (localStorage.getItem(activeJobKey) === id)
    localStorage.removeItem(activeJobKey);
}

const analysisSteps = [
  { label: "专利文献" },
  { label: "解析结果", prerequisite: "至少完成一篇文献的解析后即可查看结果" },
];

function historyInput(
  data: AnalysisPayload,
  items?: AnalysisJobView["items"],
): AnalysisInput {
  const names =
    items?.map((item) => item.name) ??
    data.analyses.map((item) => item.fileName);
  const customFocus =
    data.analyses[0]?.result.customFocus ?? data.summary?.comparisonFocus ?? "";
  // 旧记录的公开号可能带有标题。文件名不能代替本地文件重新提交。
  const numbers = names.map(
    (name) =>
      parsePatentNumber(items ? name : name.split(" · ")[0])?.normalized,
  );
  if (numbers.length && numbers.every((number) => number !== undefined)) {
    return { source: "numbers", numbers, customFocus };
  }
  return { source: "files", files: [], customFocus };
}

export function PatentAnalysisWorkspace({
  conversationId,
  onExit,
  onNew,
  onSaved,
  onBusyChange,
}: {
  conversationId: string | null;
  onExit: () => void;
  onNew: () => void;
  onSaved: (id: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const operation = useCancellableOperation();
  const [standaloneResult, setStandaloneResult] =
    useState<AnalysisPayload | null>(null);
  const [restoredInput, setRestoredInput] = useState<AnalysisInput>();
  const [resultsOpen, setResultsOpen] = useState(false);
  const [requestStage, setRequestStage] = useState<"history" | "submit" | null>(
    null,
  );
  const [job, setJob] = useState<AnalysisJobView | null>(null);
  const [jobActionBusy, setJobActionBusy] = useState(false);
  const jobActive = job?.status === "queued" || job?.status === "running";
  const loading = !!requestStage || jobActive;
  const result = job ? job.data : standaloneResult;
  const hasResults = !!result?.analyses.length;
  const showResults = resultsOpen && hasResults;
  const applyJob = (next: AnalysisJobView) => {
    setJob(next);
    if (next.status === "completed") {
      setResultsOpen(true);
      clearActiveJob(next.id);
    }
  };
  const startNew = () => {
    if (job) clearActiveJob(job.id);
    onNew();
  };
  const jobAction = async (action: "retry" | "cancel") => {
    if (!job || jobActionBusy || requestStage) return;
    setJobActionBusy(true);
    try {
      const response = await fetch(`/api/patent/parse/jobs/${job.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
        signal: AbortSignal.timeout(30000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "任务操作失败");
      applyJob(data.job);
      if (action === "retry" && data.job.status !== "completed") {
        setResultsOpen(false);
        localStorage.setItem(activeJobKey, job.id);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "任务操作失败");
    } finally {
      setJobActionBusy(false);
    }
  };
  const cancelRequest = () =>
    operation
      .cancel()
      .then(() => toast.info("已取消解析"))
      .catch((error) => toast.error(error.message));

  // 轮询只读任务状态；卸载页面不向后台发送取消请求。
  useEffect(() => {
    if (!job?.id || !jobActive) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/patent/parse/jobs/${job.id}`, {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(30000),
          ]),
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 404) {
            clearActiveJob(job.id);
            setJob(null);
            toast.error(data.error);
            return;
          }
          throw new Error(data.error || "查询进度失败");
        }
        applyJob(data.job);
        if (["queued", "running"].includes(data.job.status))
          timer = setTimeout(poll, 2000);
      } catch {
        if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [job?.id, jobActive]);

  useEffect(() => {
    if (conversationId) return;
    const id = localStorage.getItem(activeJobKey);
    if (!id) return;
    const controller = new AbortController();
    void fetch(`/api/patent/parse/jobs/${id}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    })
      .then(async (response) => {
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 404) clearActiveJob(id);
          return;
        }
        applyJob(data.job);
        setRestoredInput(historyInput(data.job.data, data.job.items));
        onSaved(data.job.conversationId);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    onBusyChange(!!requestStage);
    return () => onBusyChange(false);
  }, [requestStage, onBusyChange]);

  useEffect(() => {
    if (!conversationId) return;
    let active = true;
    const readingOperation = operation.begin();
    setRequestStage("history");
    void (async () => {
      try {
        const response = await operation.request(
          `/api/agent/conversations/${encodeURIComponent(conversationId)}`,
        );
        const data = await response.json();
        if (!response.ok || data.conversation?.type !== "analysis")
          throw new Error(data.error || "读取解析历史失败");
        if (data.searchResults?.analysisJobId) {
          const jobResponse = await operation.request(
            `/api/patent/parse/jobs/${data.searchResults.analysisJobId}`,
          );
          const jobData = await jobResponse.json();
          if (!jobResponse.ok) throw new Error(jobData.error || "读取任务失败");
          if (active) {
            setRestoredInput(historyInput(jobData.job.data, jobData.job.items));
            applyJob(jobData.job);
          }
        } else {
          if (!data.searchResults?.analyses?.length)
            throw new Error("该历史记录没有解析结果");
          if (active) {
            setJob(null);
            setStandaloneResult(data.searchResults);
            setRestoredInput(historyInput(data.searchResults));
            setResultsOpen(true);
          }
        }
      } catch (error) {
        if (active && !isOperationAbort(error))
          toast.error(
            error instanceof Error ? error.message : "读取解析历史失败",
          );
      } finally {
        operation.finish(readingOperation);
        if (active) setRequestStage(null);
      }
    })();
    return () => {
      active = false;
      readingOperation.controller.abort();
    };
  }, [conversationId]);

  const startAnalysis = async (input: AnalysisInput) => {
    if (loading || operation.cancelling || jobActionBusy) return;
    const runningOperation = operation.begin();
    setRequestStage("submit");
    try {
      const headers = new Headers({ "x-patent-background": "true" });
      let body: FormData | string;
      if (input.source === "numbers") {
        headers.set("Content-Type", "application/json");
        body = JSON.stringify({
          numbers: input.numbers,
          customFocus: input.customFocus,
        });
      } else {
        body = new FormData();
        if (input.customFocus) body.append("customFocus", input.customFocus);
        for (const file of input.files) body.append("files", file);
      }
      const response = await operation.request(
        `/api/patent/parse/${input.source}`,
        {
          method: "POST",
          headers,
          body,
        },
      );
      const data = await response.json();
      if (!response.ok || !data.success)
        throw new Error(data.error || "专利解析失败");
      if (data.job) {
        setStandaloneResult(null);
        localStorage.setItem(activeJobKey, data.job.id);
        applyJob(data.job);
        onSaved(data.job.conversationId);
        toast.success("任务已提交，离开页面后仍会继续处理");
      } else {
        setJob(null);
        setStandaloneResult(data.data);
        setResultsOpen(true);
      }
    } catch (error) {
      if (isOperationAbort(error)) return;
      toast.error(
        error instanceof Error ? error.message : "专利解析失败，请稍后重试",
      );
    } finally {
      operation.finish(runningOperation);
      setRequestStage(null);
    }
  };

  return (
    <div
      className="@container/patents flex min-h-0 flex-1 flex-col overflow-hidden"
      data-inline-analysis
    >
      <WorkspaceHeader
        title="专利解析"
        subtitle={
          showResults ? (
            <span className="hidden @min-[25rem]/patents:inline">
              已解析 {result.analyses.length} 篇专利文献
            </span>
          ) : (
            <>
              <span className="hidden @min-[33rem]/patents:inline">
                输入公开号或上传文件，
              </span>
              提取技术要点，对比专利差异
            </>
          )
        }
        onBack={onExit}
        backDisabled={!!requestStage || jobActionBusy}
        actions={
          showResults && (
            <Button
              variant="outline"
              size="sm"
              disabled={jobActionBusy}
              onClick={jobActive ? () => setResultsOpen(false) : startNew}
            >
              {jobActive ? "返回任务进度" : "新建解析"}
            </Button>
          )
        }
      />
      <WorkflowSteps
        label="专利解析步骤"
        className="px-3 py-2 sm:px-6 sm:py-3"
        steps={analysisSteps}
        current={showResults ? 1 : 0}
        lastAvailable={hasResults ? 1 : 0}
        disabled={!!requestStage || jobActionBusy}
        onChange={(index) => setResultsOpen(index === 1)}
      />
      {job && job.status !== "completed" && (
        <section
          className="shrink-0 border-b bg-card/80 px-4 py-2 sm:px-6"
          aria-label="解析任务进度"
        >
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <details className="group min-w-0 flex-1 basis-56">
              <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md text-sm marker:content-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                {jobActive && (
                  <Loader2
                    className="size-4 shrink-0 animate-spin text-primary"
                    aria-hidden="true"
                  />
                )}
                <span role="status" className="min-w-0 break-words font-medium">
                  {job.stage} · {job.completed}/{job.total} 篇
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  解析明细
                </span>
                <ChevronDown
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <ul className="mt-2 max-h-32 space-y-2 overflow-y-auto pb-2 text-xs leading-5 text-muted-foreground">
                {job.items.map((item, index) => (
                  <li key={index} className="break-words">
                    {item.name}：{item.stage}
                    {item.error && (
                      <AlertMessage tone="error" className="mt-1">
                        {item.error}
                      </AlertMessage>
                    )}
                  </li>
                ))}
              </ul>
            </details>
            <div className="flex flex-wrap items-center gap-2">
              {jobActive ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={jobActionBusy}
                  onClick={() => void jobAction("cancel")}
                >
                  取消解析
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={jobActionBusy || !!requestStage}
                  onClick={() => void jobAction("retry")}
                >
                  继续未完成阶段
                </Button>
              )}
              {hasResults && !showResults && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={jobActionBusy || !!requestStage}
                  onClick={() => setResultsOpen(true)}
                >
                  查看已完成结果
                </Button>
              )}
            </div>
          </div>
          {jobActive && (
            <progress
              className="mt-1 block h-1 w-full accent-primary"
              max={job.total || 1}
              value={job.completed}
              aria-label="单篇解析完成进度"
            />
          )}
          {job.error && (
            <AlertMessage tone="error" className="mt-2">
              {job.error}
            </AlertMessage>
          )}
        </section>
      )}
      {hasResults && (
        <AnalysisWorkflow
          key={
            job?.id ?? result.analyses.map((item) => item.fileName).join("\n")
          }
          analyses={result.analyses}
          summary={result.summary}
          hidden={!showResults}
        />
      )}
      <main
        hidden={showResults}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="mx-auto w-full max-w-[1016px] space-y-6 px-[clamp(16px,4vw,48px)] pt-3 pb-6 sm:pt-5 sm:pb-10">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            专利文献
          </h2>
          {requestStage && (
            <AlertMessage loading>
              {requestStage === "history"
                ? "正在读取解析记录…"
                : "正在提交解析任务…"}
            </AlertMessage>
          )}
          <PatentAnalysisForm
            key={restoredInput ? "history" : "new"}
            initialInput={restoredInput}
            busy={loading || jobActionBusy}
            cancelling={operation.cancelling}
            onCancel={
              requestStage || operation.cancelling ? cancelRequest : undefined
            }
            onSubmit={startAnalysis}
          />
        </div>
      </main>
    </div>
  );
}
