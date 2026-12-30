"use client";
import { AlertMessage } from "@/shared/ui/alert";
import {
  isOperationAbort,
  useCancellableOperation,
} from "@/shared/hooks/use-cancellable-operation";
import type { AnalysisJobView } from "@/modules/patents/contracts/analysis-job";
import { patentNumberForAnalysis } from "@/modules/patents/domain/patent-number";
import { Button } from "@/shared/ui/button";
import { WorkflowSteps } from "@/shared/ui/workflow-steps";

import { useEffect, useRef, useState } from "react";
import { useEventCallback } from "@/shared/hooks/use-event-callback";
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
  { label: "解析结果", prerequisite: "解析完成后即可查看结果" },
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
  const numbers = names.map((name) =>
    patentNumberForAnalysis(items ? name : name.split(" · ")[0]),
  );
  if (numbers.length && numbers.every((number) => number !== null)) {
    return { source: "numbers", numbers, customFocus };
  }
  return { source: "files", files: [], customFocus };
}

export function PatentAnalysisWorkspace({
  conversationId,
  onExit,
  onSaved,
  onBusyChange,
}: {
  conversationId: string | null;
  onExit: () => void;
  onSaved: (id: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const operation = useCancellableOperation();
  const notifyRestored = useEventCallback(onSaved);
  const documentsRef = useRef<HTMLElement>(null);
  const [standaloneResult, setStandaloneResult] =
    useState<AnalysisPayload | null>(null);
  const [restoredInput, setRestoredInput] = useState<AnalysisInput>();
  const [resultsOpen, setResultsOpen] = useState(false);
  const [requestStage, setRequestStage] = useState<"history" | "submit" | null>(
    conversationId ? "history" : null,
  );
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [job, setJob] = useState<AnalysisJobView | null>(null);
  const [retrying, setRetrying] = useState(false);
  const jobActive = job?.status === "queued" || job?.status === "running";
  const loading = !!requestStage || jobActive;
  const result = job ? job.data : standaloneResult;
  const hasResults = !jobActive && !!result?.analyses.length;
  const showResults = resultsOpen && hasResults;

  useEffect(() => {
    if (loading && !showResults) documentsRef.current?.scrollTo({ top: 0 });
  }, [loading, showResults]);

  const applyJob = (next: AnalysisJobView) => {
    setJob(next);
    if (next.status === "completed") {
      setResultsOpen(true);
      clearActiveJob(next.id);
    }
  };
  const retryJob = async () => {
    if (!job || retrying || requestStage) return;
    setRetrying(true);
    try {
      const response = await fetch(`/api/patent/parse/jobs/${job.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
        signal: AbortSignal.timeout(30000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "任务操作失败");
      applyJob(data.job);
      if (data.job.status !== "completed") {
        setResultsOpen(false);
        localStorage.setItem(activeJobKey, job.id);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "任务操作失败");
    } finally {
      setRetrying(false);
    }
  };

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
    onBusyChange(!!requestStage);
    return () => onBusyChange(false);
  }, [requestStage, onBusyChange]);

  useEffect(() => {
    const activeJobId = conversationId
      ? null
      : localStorage.getItem(activeJobKey);
    if (!conversationId && !activeJobId) return;

    const controller = new AbortController();
    const read = (url: string) =>
      fetch(url, {
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(30000),
        ]),
      });
    setRequestStage("history");
    setHistoryError("");
    void (async () => {
      try {
        let jobId = activeJobId;
        if (conversationId) {
          const response = await read(
            `/api/agent/conversations/${encodeURIComponent(conversationId)}`,
          );
          const data = await response.json();
          if (controller.signal.aborted) return;
          if (!response.ok || data.conversation?.type !== "analysis")
            throw new Error(data.error || "读取解析历史失败");

          // 完成后的会话同时保存结果和任务编号。优先读取结果，不依赖后台任务仍然可查。
          const saved:
            | (AnalysisPayload & { analysisJobId?: string })
            | undefined = data.searchResults ?? data.conversation.searchResults;
          jobId = saved?.analysisJobId ?? null;
          if (saved?.analyses?.length) {
            const input = historyInput(saved);
            setJob(null);
            setRestoredInput(input);
            setStandaloneResult(
              input.source === "numbers"
                ? {
                    ...saved,
                    analyses: saved.analyses.map((item, index) => ({
                      ...item,
                      fileName: item.fileName.replace(
                        /^(.*?)(?= · |$)/,
                        input.numbers[index],
                      ),
                    })),
                  }
                : saved,
            );
            if (jobId) clearActiveJob(jobId);
            setResultsOpen(true);
            return;
          }
        }
        if (!jobId) throw new Error("该历史记录没有解析结果");
        const response = await read(
          `/api/patent/parse/jobs/${encodeURIComponent(jobId)}`,
        );
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 404) clearActiveJob(jobId);
          if (!conversationId && response.status === 404) return;
          throw new Error(data.error || "读取解析任务失败");
        }
        setRestoredInput(historyInput(data.job.data, data.job.items));
        applyJob(data.job);
        if (!conversationId) notifyRestored(data.job.conversationId);
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error ? error.message : "读取解析历史失败";
        if (conversationId) setHistoryError(message);
        else toast.error(message);
      } finally {
        if (!controller.signal.aborted) setRequestStage(null);
      }
    })();
    return () => controller.abort();
  }, [conversationId, historyAttempt, notifyRestored]);

  const startAnalysis = async (input: AnalysisInput) => {
    if (loading || retrying) return;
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

  const requestMessage =
    requestStage === "history" ? "正在读取解析记录…" : "正在提交解析任务…";
  const parsingDocuments = jobActive && job.stage.startsWith("解析专利");
  const stage = parsingDocuments ? "正在解析专利" : job?.stage;
  const completedCount = job
    ? `（已完成 ${job.completed}/${job.total} 篇）${jobActive ? "…" : ""}`
    : "";
  const jobProgress = job && job.status !== "completed" && (
    <section aria-label="解析任务进度" className="space-y-2">
      <AlertMessage
        inline
        loading={jobActive}
        aria-label={`${stage}${completedCount}`}
      >
        {stage}
        <span className="inline-block">{completedCount}</span>
      </AlertMessage>
      {!jobActive && (
        <>
          {job.error && (
            <AlertMessage inline tone="error">
              {job.error}
            </AlertMessage>
          )}
          <Button
            size="sm"
            disabled={retrying || !!requestStage}
            onClick={() => void retryJob()}
          >
            继续未完成阶段
          </Button>
        </>
      )}
    </section>
  );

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
        backDisabled={!!requestStage || retrying}
      />
      <WorkflowSteps
        label="专利解析步骤"
        className="px-3 py-2 sm:px-6 sm:py-3"
        steps={analysisSteps}
        current={showResults ? 1 : 0}
        lastAvailable={hasResults ? 1 : 0}
        disabled={!!requestStage || retrying}
        onChange={(index) => setResultsOpen(index === 1)}
      />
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
        ref={documentsRef}
        hidden={showResults}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="mx-auto w-full max-w-[1016px] space-y-6 px-[clamp(16px,4vw,48px)] pt-3 pb-6 sm:pt-5 sm:pb-10">
          <header className="space-y-3">
            <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              专利文献
            </h2>
            {requestStage ? (
              <AlertMessage loading aria-label={requestMessage}>
                {requestMessage}
              </AlertMessage>
            ) : historyError ? (
              <AlertMessage inline tone="error">
                <p>{historyError}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setHistoryAttempt((n) => n + 1)}
                >
                  重新读取
                </Button>
              </AlertMessage>
            ) : (
              jobProgress
            )}
          </header>
          {requestStage !== "history" && !historyError && (
            <PatentAnalysisForm
              key={restoredInput ? "history" : "new"}
              initialInput={restoredInput}
              busy={loading || retrying}
              onSubmit={startAnalysis}
            />
          )}
        </div>
      </main>
    </div>
  );
}
