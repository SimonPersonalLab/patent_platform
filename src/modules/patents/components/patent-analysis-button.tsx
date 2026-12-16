"use client";
import { AlertMessage } from "@/shared/ui/alert";
import { useState } from "react";
import { AnalysisMarkdown } from "@/modules/patents/components/analysis-markdown";
import { Button } from "@/shared/ui/button";
export function PatentAnalysisButton({ id }: { id: string }) {
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const analyze = async () => {
    setLoading(true);
    setError("");
    try {
      const r = await fetch(`/api/patents/${id}/analysis`, {
        method: "POST",
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "解析失败，请稍后重试");
      if (typeof d.data?.content !== "string")
        throw new Error("解析结果格式不正确，请重试");
      setContent(d.data.content);
    } catch (error) {
      setError(
        error instanceof Error &&
          error.name !== "TimeoutError" &&
          error.name !== "AbortError" &&
          !(error instanceof TypeError) &&
          !(error instanceof SyntaxError)
          ? error.message
          : "解析超时或连接失败，请稍后重试",
      );
    } finally {
      setLoading(false);
    }
  };
  return (
    <section className="mt-6 rounded-xl border p-5">
      <Button onClick={analyze} disabled={loading || Boolean(content)}>
        {loading ? "解析中…" : "专利解析"}
      </Button>
      {error && (
        <AlertMessage tone="error" className="mt-3">{error}</AlertMessage>
      )}
      {content && (
        <AnalysisMarkdown className="mt-4 text-sm leading-7">{content}</AnalysisMarkdown>
      )}
    </section>
  );
}
