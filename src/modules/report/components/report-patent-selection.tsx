"use client";

import { useRef, useState } from "react";
import { initialResults, type ResultView } from "../domain/workspace-draft";
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, ChevronUp, ListChecks, Search, X } from "lucide-react";
import { patentReportDetailHref } from "@/modules/patent-search/client/navigation";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { IpcCodeBadge, useIpcMeanings } from "@/modules/patent-search/components/ipc-code-editor";
import { cn } from "@/shared/utils";
import { formatPatentPublicationNumber } from "../domain/comparison-summary";
import type { ReportWorkflowContext } from "../contracts";
import { describeSearchFilters, MAX_SELECTED_PATENTS } from "../domain/search-conditions";
import { ReportSearchGuidance } from "./report-search-guidance";
import { ReportLoading } from "./report-step-heading";
import { filterResultSources, reportResultSources } from "../domain/result-sources";
import { ResultSourceFilter, ResultSourceLabels } from "./result-source-filter";

export type Patent = NonNullable<ReportWorkflowContext["searchResult"]>["items"][number];
const PAGE_SIZE = 10;


function hitSources(patent: Patent) {
  const routes = patent.retrievalRouteIds ?? [];
  return [
    ...(routes.some(id => id.endsWith(":keyword") || id === "confirmed-formula") ? ["检索式命中"] : []),
    ...(routes.some(id => id.endsWith(":semantic")) ? ["语义命中"] : []),
  ];
}

export function readSelection(runId: string, items: Patent[], previous: string[]) {
  const key = "report-selection:" + runId;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "null");
    if (Array.isArray(saved)) return items.filter(item => saved.includes(item.id)).map(item => item.id).slice(0, MAX_SELECTED_PATENTS);
  } catch { /* 不允许会话存储时仍能在当前页面选篇。 */ }
  return items.filter(item => previous.includes(item.id)).map(item => item.id);
}

export function saveSelection(runId: string, ids: string[]) {
  try { sessionStorage.setItem("report-selection:" + runId, JSON.stringify(ids)); } catch { /* 保留本页状态。 */ }
}

export function ReportPatentSelection({
  items, state, conversationId, busy, ids, onSelection, onContinue, view, onView,
}: {
  view?: ResultView;
  onView?: (next: ResultView) => void;
  items: Patent[];
  state: ReportWorkflowContext;
  conversationId: string;
  busy: boolean;
  ids: string[];
  onSelection: (ids: string[]) => void;
  onContinue: () => void;
}) {
  const [localView, setView] = useState(initialResults);
  const { page, filter, onlySelected, resultFilter } = view ?? localView;
  const update = (changes: Partial<ResultView>) => (onView ?? setView)({ page, filter, onlySelected, resultFilter, ...changes });
  const list = useRef<HTMLDivElement>(null);
  const selected = items.filter(item => ids.includes(item.id));
  const sources = reportResultSources(state, new Set(items.flatMap(item => item.retrievalRouteIds ?? [])));
  const matching = filterResultSources(sources, resultFilter ?? {});
  const activeFilter = sources.length > 1 && matching.length ? resultFilter : undefined;
  const sourceIds = new Set(matching.map(source => source.id));
  const narrowed = activeFilter?.routeId || activeFilter?.featureId || activeFilter?.method;
  const visible = items.filter(item => (!narrowed || item.retrievalRouteIds?.some(id => sourceIds.has(id))) &&
    (!onlySelected || ids.includes(item.id)) &&
    [item.title, formatPatentPublicationNumber(item), item.docNumber, item.applicant, item.abstract, ...item.ipcCodes].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const shown = visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const ipcLookup = useIpcMeanings(shown.flatMap(item => item.ipcCodes));
  const filters = describeSearchFilters(state.manualSearch);
  const total = state.searchResult?.total ?? items.length;
  const toggle = (id: string) => onSelection(ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id].slice(0, MAX_SELECTED_PATENTS));
  const changePage = (value: number) => {
    update({ page: value });
    list.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div ref={list} className="scroll-mt-4 space-y-4">
      <div className="@container/step-title">
        <h2 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight sm:text-3xl @max-[20rem]/step-title:gap-1 @max-[20rem]/step-title:text-lg @max-[16rem]/step-title:text-base">
          专利检索结果
          <span className="text-sm font-normal tracking-normal text-muted-foreground sm:text-base @max-[18rem]/step-title:text-xs">{items.length} 篇</span>
        </h2>
        {total > items.length && <p className="mt-1 text-xs text-muted-foreground">本次共匹配 {total.toLocaleString()} 篇，展示排序靠前的 {items.length} 篇。可缩小检索范围。</p>}
        <ReportLoading />
      </div>
      {!!state.retrievalWarnings?.length && <ReportSearchGuidance formula="" plan={state.retrievalPlan} warnings={state.retrievalWarnings} warningsOnly />}
      {filters.length > 0 && <ul aria-label="本次筛选条件" className="flex flex-wrap gap-2 text-sm">
        {filters.map(label => <li key={label} className="max-w-full rounded-lg border bg-card px-3 py-1.5 break-words">{label}</li>)}
      </ul>}
      <div className="min-w-0">
        <section aria-label="候选专利" className="min-w-0">
          {sources.length > 1 && <div className="mb-3">
            <ResultSourceFilter sources={sources} value={activeFilter ?? {}} disabled={busy}
              onChange={next => update({ resultFilter: next, page: 1 })} />
          </div>}
          {items.length > 0 && <div className="flex flex-wrap items-center gap-3 border-b pb-4">
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border bg-card px-3 focus-within:ring-2 focus-within:ring-ring/30">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <input type="search" aria-label="筛选本次结果" placeholder="筛选标题、公开号、申请人或摘要" value={filter}
                className="h-9 w-full min-w-0 bg-transparent text-sm outline-none" onChange={event => { update({ filter: event.target.value, page: 1 }); }} />
            </label>
            <Button variant={onlySelected ? "secondary" : "ghost"} size="sm" aria-pressed={onlySelected} onClick={() => { update({ onlySelected: !onlySelected, page: 1 }); }}>
              只看已选 ({selected.length})
            </Button>
          </div>}
          {(narrowed || filter.trim() || onlySelected) && <p role="status" className="pt-3 text-xs text-muted-foreground">
            本次候选中符合筛选条件的专利共 {visible.length} 篇
          </p>}
          {!shown.length && <div className="space-y-2 px-4 py-12 text-center">
            <p className="font-medium">{items.length ? "没有符合筛选条件的专利" : "本次没有检索到可选专利"}</p>
            <p className="text-sm text-muted-foreground">{items.length ? "请清空筛选或关闭「只看已选」。" : "可调整检索式、放宽筛选条件，或在「生成报告」中补充文献。"}</p>
          </div>}
          <ul className="divide-y">
            {shown.map(patent => {
              const checked = ids.includes(patent.id);
              const number = formatPatentPublicationNumber(patent);
              const href = patentReportDetailHref(patent.id, conversationId);
              return (
                <li key={patent.id} className={cn("flex items-start gap-3 rounded-xl px-2 py-5 transition-colors sm:gap-4 sm:px-4", checked && "bg-accent/60")}>
                  <input type="checkbox" className="mt-1 size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed" checked={checked}
                    aria-label={`选择专利 ${number} ${patent.title}`} disabled={busy || (!checked && ids.length >= MAX_SELECTED_PATENTS)} onChange={() => toggle(patent.id)} />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <h3 className="font-semibold leading-6 [overflow-wrap:anywhere] sm:text-lg">
                      <a href={href} target="_blank" rel="noopener noreferrer" className="hover:text-primary hover:underline">{patent.title || number}</a>
                    </h3>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-muted-foreground">
                      <span className="font-mono text-foreground">{number}</span>
                      {patent.applicant && <span>{patent.applicant}</span>}
                      {patent.pubDate && <span>公开日 {patent.pubDate}</span>}
                    </div>
                    {patent.abstract && <p className="line-clamp-3 text-[15px] leading-7 [overflow-wrap:anywhere]">{patent.abstract}</p>}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {patent.ipcCodes.map(code => <IpcCodeBadge key={code} code={code} lookup={ipcLookup} />)}
                      {sources.some(source => patent.retrievalRouteIds?.includes(source.id))
                        ? <ResultSourceLabels sources={sources} ids={patent.retrievalRouteIds} />
                        : hitSources(patent).map(source => <span className="text-muted-foreground" key={source}>{source}</span>)}
                      {!!patent.retrievalFeatureTotal && <span className="text-muted-foreground">命中 {patent.retrievalMatchedFeatureCount}/{patent.retrievalFeatureTotal} 项特征</span>}
                      <div className="ml-auto flex flex-wrap items-center gap-3">
                        <PatentQuickAnalysis number={number} title={patent.title} disabled={busy} />
                        <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-sm font-medium text-primary hover:bg-accent">
                          查看详情<ArrowUpRight className="size-4" /><span className="sr-only">（新标签页）</span>
                        </a>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {pageCount > 1 && <div className="flex items-center justify-center gap-3 border-t p-4 text-sm">
            <Button variant="outline" size="sm" disabled={current === 1} onClick={() => changePage(current - 1)}><ChevronLeft />上一页</Button>
            {current} / {pageCount}
            <Button variant="outline" size="sm" disabled={current === pageCount} onClick={() => changePage(current + 1)}>下一页<ChevronRight /></Button>
          </div>}
        </section>
        <aside aria-label="已选专利" className="sticky bottom-0 z-10 space-y-2 rounded-t-xl border bg-card px-2 py-3 shadow-sm sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="ghost" className="px-1 sm:px-3">
                  <ListChecks /><span aria-live="polite">已选 {selected.length} / {MAX_SELECTED_PATENTS} 篇</span><ChevronUp />
                </Button>
              </DialogTrigger>
              <DialogContent aria-describedby={undefined}>
                <DialogHeader><DialogTitle>已选文献 · {selected.length} 篇</DialogTitle></DialogHeader>
                {selected.length ? <>
                  <ul className="max-h-[50dvh] divide-y overflow-y-auto text-sm">
                    {selected.map(item => <li key={item.id} className="flex items-center gap-2 py-3">
                      <div className="min-w-0 flex-1 break-words">{item.title}
                        <p className="mt-1 font-mono text-xs text-muted-foreground">{formatPatentPublicationNumber(item)}</p>
                      </div>
                      <Button size="icon-sm" variant="ghost" aria-label={`取消选择 ${item.title}`} onClick={() => toggle(item.id)} disabled={busy}><X /></Button>
                    </li>)}
                  </ul>
                  <Button variant="outline" onClick={() => onSelection([])} disabled={busy}>清空已选文献</Button>
                </> : <p className="text-sm text-muted-foreground">勾选要比对的专利后，可在这里核对名单。</p>}
              </DialogContent>
            </Dialog>
            <Button className="ml-auto" disabled={!selected.length || busy} onClick={onContinue}>带入报告<ArrowRight /></Button>
          </div>
        </aside>
      </div>
    </div>
  );
}
