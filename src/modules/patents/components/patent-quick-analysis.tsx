"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useRef, useState } from "react";
import { FileSearch } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { isOperationAbort, useCancellableOperation } from "@/shared/hooks/use-cancellable-operation";
import { patentNumberForAnalysis } from "../domain/patent-number";
import type { PatentAnalysisData } from "./analysis-workflow";
import { AnalysisMarkdown } from "@/modules/patents/components/analysis-markdown";

export function PatentQuickAnalysis({ number, kind, title, disabled = false }: { number: string; kind?: string; title: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [analysis, setAnalysis] = useState<PatentAnalysisData | null>(null);
  const operation = useCancellableOperation();
  const attempt = useRef(0);
  const publicationNumber = patentNumberForAnalysis(number, kind);
  const analyze = async () => {
    if (!publicationNumber || loading) return;
    const running = operation.begin();
    const currentAttempt = ++attempt.current;
    setLoading(true); setError("");
    try {
      const response = await operation.request("/api/patent/parse/numbers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ numbers: [publicationNumber] }) });
      const payload = await response.json();
      if (!response.ok || !payload.success) throw new Error(payload.error || "专利解析失败，请重试。");
      const result = payload.data?.analyses?.[0];
      if (!result?.result || ["inventionName", "technicalField", "technicalProblem", "technicalSolution", "technicalEffect"].some(key => typeof result.result[key] !== "string") || !result.meta)
        throw new Error("专利解析结果格式不正确，请重试。");
      if (attempt.current === currentAttempt) setAnalysis(result);
    } catch (cause) {
      if (attempt.current === currentAttempt && !isOperationAbort(cause)) setError(cause instanceof Error && !(cause instanceof TypeError) && !(cause instanceof SyntaxError) ? cause.message : "专利解析连接失败或响应异常，请重试。");
    } finally { operation.finish(running); if (attempt.current === currentAttempt) setLoading(false); }
  };
  return <Dialog open={open} onOpenChange={value => {
    setOpen(value);
    if (!value) { attempt.current++; setLoading(false); void operation.cancel().catch(() => {}); }
  }}>
    <DialogTrigger asChild><Button type="button" variant="outline" size="sm" className="shrink-0" disabled={disabled || !publicationNumber} aria-label={`快速解析：${title}`} onClick={() => { if (!analysis) void analyze(); }}>
      <FileSearch className="size-4" aria-hidden="true" />快速解析
    </Button></DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader><DialogTitle className="pr-5 leading-7">{title}</DialogTitle><DialogDescription>{publicationNumber} · 专利解析</DialogDescription></DialogHeader>
      {loading && <AlertMessage loading>正在读取专利正文并解析，请稍候…</AlertMessage>}
      {error && <AlertMessage tone="error"><p>{error}</p><Button variant="outline" size="sm" disabled={loading} onClick={() => void analyze()}>重试解析</Button></AlertMessage>}
      {analysis && <div className="space-y-4">
        {analysis.meta.processingMode === "batched" && <AlertMessage>全文请求超出模型上下文，已完成 {analysis.meta.batchCount} 批解析并统一归并。</AlertMessage>}
        {analysis.meta.truncated && <AlertMessage tone="warning">本次仅解析部分正文，结果受已分析材料范围限制。</AlertMessage>}
        {analysis.result.technicalOverview && <section className="min-w-0 rounded-lg bg-muted/40 p-4"><h4 className="mb-2 font-medium">技术概述</h4><AnalysisMarkdown className="text-sm leading-7">{analysis.result.technicalOverview}</AnalysisMarkdown></section>}
        {([ ["技术领域", analysis.result.technicalField], ["技术问题", analysis.result.technicalProblem], ["技术方案", analysis.result.technicalSolution], ["技术效果", analysis.result.technicalEffect] ] as const).map(([label, text]) => <section key={label} className="min-w-0"><h4 className="mb-2 font-medium">{label}</h4><AnalysisMarkdown className="text-sm leading-7">{text || "现有材料未明确记载"}</AnalysisMarkdown></section>)}
      </div>}
    </DialogContent>
  </Dialog>;
}
