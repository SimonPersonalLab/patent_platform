"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { patentReportDetailHref } from "@/modules/patent-search/client/navigation";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";
import type { RelatedDocument } from "@/modules/patents/server/related-patents";

const labels = { application: "同一申请", priority: "相同优先权记录", cited: "该文献引用", citing: "引用该文献" };

export function RelatedDocuments({ id, conversationId }: { id: string; conversationId: string }) {
  const [data, setData] = useState<{ items: RelatedDocument[]; more: boolean }>();
  const [error, setError] = useState("");
  async function read() {
    if (data) return;
    setError("");
    try {
      const response = await fetch("/api/patents/" + encodeURIComponent(id) + "/related");
      if (!response.ok) throw new Error();
      setData(await response.json());
    } catch { setError("关联文献暂时无法读取，请稍后重试。"); }
  }
  return <Dialog onOpenChange={value => { if (value) void read(); }}>
    <DialogTrigger asChild><button className="min-h-8 text-sm text-primary hover:underline" type="button">同族与引证</button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>同族线索与引证</DialogTitle></DialogHeader>
      <p className="text-sm leading-6 text-muted-foreground">根据本库的申请号、完整优先权记录和引证记录查找。相同优先权仅作为同族线索，未收录的关系不会显示。</p>
      {error || (!data ? "正在读取…" : !data.items.length ? "本库没有可展示的关联记录。" : <>
        <ul className="divide-y text-sm">{data.items.map((item, i) => {
          const number = item.country ? formatPublicationNumber(item) : item.docNumber + (item.kind || "");
          return <li className="space-y-1 py-3" key={i}>
            <p className="text-xs text-muted-foreground">{labels[item.relation]}</p>
            {item.id ? <a href={patentReportDetailHref(item.id, conversationId)} target="_blank" rel="noopener noreferrer"
              className="break-words text-primary hover:underline">{number} {item.title}</a> : number}
          </li>;
        })}</ul>
        {data.more && <p className="text-xs text-muted-foreground">仅展示前 100 条关联记录。</p>}
      </>)}
    </DialogContent>
  </Dialog>;
}
