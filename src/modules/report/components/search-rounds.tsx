"use client";

import { useState } from "react";
import { History, Star, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { ipcPolicies, searchModes, type Exploration } from "@/modules/patent-search/contracts/exploration";
import { formatPatentPublicationNumber } from "../domain/comparison-summary";
import type { SearchReference } from "../domain/workspace-draft";
import { describeSearchFilters } from "../domain/search-conditions";
import { patentReportDetailHref } from "@/modules/patent-search/client/navigation";

type Round = Partial<Pick<Exploration, "ipc" | "ipcPolicy" | "topK">> & { solution?: boolean; filters?: SearchStrategy; comparable?: boolean; id: string; createdAt: string; total: number; summary: string; mode?: Exploration["mode"] };
export function SearchRounds({ taskId, onOpen, onCompare, busy }: {
  onCompare?: (id: string) => void;
  taskId: string; onOpen: (id: string, edit: boolean) => void; busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [rounds, setRounds] = useState<Round[]>();
  const [error, setError] = useState(false);
  async function load() {
    setRounds(undefined);
    setError(false);
    try {
      const response = await fetch("/api/agent/reports/" + taskId + "/results");
      if (!response.ok) throw new Error();
      setRounds((await response.json()).rounds);
    } catch { setError(true); }
  }
  const restore = (id: string, edit: boolean) => { setOpen(false); onOpen(id, edit); };
  return <Dialog open={open} onOpenChange={value => { setOpen(value); if (value) void load(); }}>
    <DialogTrigger asChild><Button type="button" variant="outline" size="sm" disabled={busy}><History /><span className="@max-[27rem]/step-title:sr-only">检索记录</span></Button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>本项目检索记录</DialogTitle></DialogHeader>
      {error ? <p>检索记录读取失败，请重新打开。</p> : !rounds ? <p>正在读取…</p> : !rounds.length ? <p>还没有检索记录。</p> :
        <ol className="divide-y text-sm">{rounds.map((round, i) => {
          const previous = rounds[i + 1];
          const conditions = describeSearchFilters(round.filters);
          if (round.solution) conditions.unshift("含整体方案语义");
          if (round.ipcPolicy && round.ipc) {
            const codes = round.ipcPolicy === "off" ? "" : round.ipc;
            conditions.unshift(["附加 IPC", ipcPolicies[round.ipcPolicy], codes].filter(Boolean).join(" "));
          }
          if (round.mode !== "formula" && round.topK) conditions.push("语义上限 " + round.topK + " 篇");
          const change = previous && round.total - previous.total;
          return <li key={round.id} className="space-y-2 py-4">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{searchModes[round.mode ?? "formula"]} · {round.total} 篇</strong>
              {round.id === taskId && <span className="text-xs text-primary">当前</span>}
              <time className="ml-auto text-xs text-muted-foreground">{new Date(round.createdAt).toLocaleString("zh-CN")}</time>
            </div>
            <p className="line-clamp-3 break-all leading-6">{round.summary || "按条件检索"}</p>
            {!!conditions.length && <p className="break-words text-xs leading-5 text-muted-foreground">{conditions.join(" · ")}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-xs text-muted-foreground">{previous && "总数较上轮 " + (change > 0 ? "+" : "") + change}</span>
              {onCompare && round.comparable && round.id !== taskId &&
                <Button size="sm" variant="ghost" onClick={() => { setOpen(false); onCompare(round.id); }}>查看较此轮新增</Button>}
              <Button size="sm" variant="ghost" onClick={() => restore(round.id, true)}>复用条件</Button>
              <Button size="sm" variant="outline" onClick={() => restore(round.id, false)}>查看结果</Button>
            </div>
          </li>;
        })}</ol>}
    </DialogContent>
  </Dialog>;
}

export function Favorites({ items, selected, onToggle, onRemove, conversationId, busy }: {
  items: SearchReference[]; selected: string[]; onToggle: (item: SearchReference) => void;
  onRemove: (item: SearchReference) => void; conversationId: string; busy: boolean;
}) {
  return <Dialog>
    <DialogTrigger asChild><Button disabled={busy} variant="outline" size="sm"><Star /><span><span className="@max-[27rem]/step-title:sr-only">收藏夹 </span>({items.length})</span></Button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>本项目收藏夹</DialogTitle></DialogHeader>
      <p className="text-sm leading-6 text-muted-foreground">不同轮次的收藏保留在这里。勾选需要比对的文献后，可一起带入报告。</p>
      <ul className="divide-y">{items.map(item => {
        const checked = selected.includes(item.id);
        return <li className="flex items-start gap-3 py-3 text-sm" key={item.id}>
          <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={checked}
            aria-label={"选择收藏 " + item.title} disabled={busy} onChange={() => onToggle(item)} />
          <a className="min-w-0 flex-1 break-words hover:underline" href={patentReportDetailHref(item.id, conversationId)} target="_blank" rel="noopener noreferrer">
            {item.title}<span className="mt-1 block text-xs text-muted-foreground">{formatPatentPublicationNumber(item)}</span>
          </a>
          <Button variant="ghost" size="icon-sm" aria-label={"取消收藏 " + item.title} onClick={() => onRemove(item)}><X /></Button>
        </li>;
      })}</ul>
    </DialogContent>
  </Dialog>;
}
