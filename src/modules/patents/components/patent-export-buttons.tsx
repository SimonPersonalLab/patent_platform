"use client";

import { useState } from "react";
import { Download, FileText, Loader2 } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";

export function PatentExportButtons({ patentId }: { patentId: string }) {
  const [exporting, setExporting] = useState<"pdf" | "docx" | null>(null);
  const download = async (format: "pdf" | "docx") => {
    if (exporting) return;
    setExporting(format);
    try {
      const response = await fetch(
        `/api/patents/${encodeURIComponent(patentId)}/export?format=${format}`,
      );
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "专利文档导出失败");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const filename = response.headers
        .get("Content-Disposition")
        ?.match(/filename\*=UTF-8''(.+)$/i)?.[1];
      link.download = filename
        ? decodeURIComponent(filename)
        : `专利文献.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const warnings = Number(
        response.headers.get("X-Patent-Export-Warnings") || 0,
      );
      if (warnings)
        toast.warning(
          `文档已导出，${warnings} 张附图无法读取，已在文档中标明。`,
        );
      else toast.success("专利文档已导出");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "专利文档导出失败");
    } finally {
      setExporting(null);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      aria-label="导出专利文档"
    >
      <Button
        type="button"
        onClick={() => void download("pdf")}
        disabled={Boolean(exporting)}
        className="gap-2"
      >
        {exporting === "pdf" ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="size-4" aria-hidden="true" />
        )}
        {exporting === "pdf" ? "正在导出 PDF" : "导出 PDF"}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => void download("docx")}
        disabled={Boolean(exporting)}
        className="gap-2"
      >
        {exporting === "docx" ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <FileText className="size-4" aria-hidden="true" />
        )}
        {exporting === "docx" ? "正在导出 Word" : "导出 Word"}
      </Button>
    </div>
  );
}
