"use client";

import { ipcPolicies } from "@/modules/patent-search/contracts/exploration";
import { useSearchPage } from "./use-search-page";
import { RelatedDocuments } from "./related-documents";
import { Favorites, SearchRounds } from "./search-rounds";
import type { SearchReference } from "../domain/workspace-draft";
import { useRef, useState } from "react";
import { initialResults, type ResultView } from "../domain/workspace-draft";
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, ChevronUp, ListChecks, Search, Star, X } from "lucide-react";
import { patentReportDetailHref } from "@/modules/patent-search/client/navigation";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { IpcCodeBadge, useIpcMeanings } from "@/modules/patent-search/components/ipc-code-editor";
import { cn } from "@/shared/utils";
import { formatPatentPublicationNumber } from "../domain/comparison-summary";
import type { ReportWorkflowContext } from "../contracts";
import { describeSearchFilters } from "../domain/search-conditions";
import { ReportSearchGuidance } from "./report-search-guidance";
import { ReportLoading } from "./report-step-heading";
import { formulaTypeLabels } from "@/modules/patent-search/domain/formula-set";
import { filterResultSources, matchesResultSources, reportResultSources, resultSourceCounts, type ResultFilter } from "../domain/result-sources";
import { PassageEvidence, ResultSourceFilter } from "./result-source-filter";

export type Patent = NonNullable<ReportWorkflowContext["searchResult"]>["items"][number];
const PAGE_SIZE = 10;

export function readSelection(runId: string, items: Patent[], previous: string[]) {
  const key = "report-selection:" + runId;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "null");
    if (Array.isArray(saved)) return items.filter(item => saved.includes(item.id)).map(item => item.id);
  } catch { /* 不允许会话存储时仍能在当前页面选篇。 */ }
  return items.filter(item => previous.includes(item.id)).map(item => item.id);
}

export function saveSelection(runId: string, ids: string[]) {
  try { sessionStorage.setItem("report-selection:" + runId, JSON.stringify(ids)); } catch { /* 保留本页状态。 */ }
}

export function ReportPatentSelection({
  items, state, conversationId, busy, ids, onSelection, onContinue, view, onView,
  taskId, onRound, picked = [], favorites = [], onFavorite, onSimilar,
}: {
  view?: ResultView;
  onView?: (next: ResultView) => void;
  items: Patent[];
  state: ReportWorkflowContext;
  conversationId: string;
  busy: boolean;
  ids: string[];
  taskId?: string;
  onRound?: (id: string, edit: boolean) => void;
  picked?: SearchReference[];
  favorites?: SearchReference[];
  onFavorite?: (item: SearchReference) => void;
  onSimilar?: (patent: Patent) => void;
  onSelection: (ids: string[], item?: SearchReference) => void;
  onContinue: () => void;
}) {
  const [localView, setView] = useState(initialResults);
  const currentView = view ?? localView;
  const { page, filter, onlySelected, resultFilter, cursors = [] } = currentView;
  const update = (changes: Partial<ResultView>) => (onView ?? setView)({ ...currentView, ...(changes.page === 1 ? { cursors: [] } : {}), ...changes });
  const list = useRef<HTMLDivElement>(null);
  const snapshot = state.searchResult?.exploration;
  const options = state.manualSearch?.exploration;
  const selected: Patent[] = ids.flatMap(id => {
    const item = items.find(patent => patent.id === id);
    const ref = picked.find(patent => patent.id === id);
    return item ? [item] : ref ? [{ ...ref, abstract: "", applicant: "", ipcCodes: [] }] : [];
  });
  const routeIds = new Set(items.flatMap(item => item.retrievalRouteIds ?? []));
  const sources = reportResultSources(state, routeIds).filter(s => !snapshot || ["ready", "empty"].includes(snapshot.status) || s.method !== "semantic");
  // 旧任务缺少特征计划时，仅展示实际保存的命中通道，仍按原始来源标识筛选。
  if (!snapshot && !sources.length) {
    for (const channel of ["keyword", "semantic"] as const) {
      const ids = [...routeIds].filter(id => id.endsWith(":" + channel));
      ids.forEach((id, index) => sources.push({
        id, method: channel === "semantic" ? "semantic" : "formula",
        channelLabel: channel === "semantic" ? "语义命中" : "检索式命中",
        label: ids.length > 1 ? "来源 " + (index + 1) : "", title: "", formula: "",
      }));
    }
  }
  const matching = filterResultSources(sources, resultFilter ?? {});
  const activeFilter = matching.length ? resultFilter : undefined;
  const sourceIds = new Set(matching.map(source => source.id));
  const narrowed = activeFilter?.routeId || activeFilter?.featureId || activeFilter?.method || activeFilter?.formulaType;
  const remote = useSearchPage(taskId, state.searchResult, currentView, narrowed ? [...sourceIds] : undefined);
  const visible = (onlySelected && options ? selected : items).filter(item => (!narrowed || matchesResultSources(matching, item.retrievalRouteIds, activeFilter?.method === "both")) &&
    (!onlySelected || ids.includes(item.id)) &&
    [item.title, formatPatentPublicationNumber(item), item.docNumber, item.applicant, item.abstract, ...item.ipcCodes].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  const visibleCount = remote.enabled ? remote.page?.total ?? 0 : visible.length;
  const pageCount = Math.max(1, Math.ceil(visibleCount / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const shown = remote.enabled ? remote.page?.items ?? [] : visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const ipcLookup = useIpcMeanings(shown.flatMap(item => item.ipcCodes));
  const filters = describeSearchFilters(state.manualSearch);
  const warnings = [...(state.retrievalWarnings ?? [])];
  if (snapshot?.review?.unavailable) warnings.push("部分正文暂不可用，已保留检索结果。");
  const total = state.searchResult?.total ?? items.length;
  const counts = resultSourceCounts(sources, snapshot, total, items);
  const toggle = (id: string, item?: SearchReference) => onSelection(ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id], item);
  if (options?.ipc && options.ipcPolicy !== "off") filters.push("IPC " + ipcPolicies[options.ipcPolicy] + " " + options.ipc);
  const scrollToResults = () => list.current?.closest("[data-report-scroll]")?.scrollTo({ top: 0 });
  const changeSource = (next: ResultFilter) => {
    update({ resultFilter: next.routeId || next.method || next.layer || next.formulaType ? next : undefined, channel: next.method === "both" ? "both" : "all", page: 1,
      ...(options && onlySelected ? { onlySelected: false } : {}) });
    scrollToResults();
  };
  const fullRound = !currentView.against && !onlySelected && !filter.trim();
  const sourceControls = { sources, snapshot: fullRound ? snapshot : undefined, count: fullRound ? counts?.count : undefined,
    value: activeFilter ?? {}, disabled: busy, onChange: changeSource };
  const changePage = (value: number) => {
    const next = remote.page?.next;
    update({ page: value, ...(remote.enabled ? {
      cursors: value > page && next ? [...cursors.slice(0, page - 1), next] : cursors.slice(0, value - 1),
    } : {}) });
    scrollToResults();
  };

  return (
    <div ref={list} className="min-w-0">
      <section aria-label="候选专利" className="min-w-0">
        <header className="@container/step-title sticky top-0 z-20 space-y-3 border-b bg-background py-3 sm:pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-baseline gap-2 text-2xl font-semibold tracking-tight @min-[36rem]/step-title:text-3xl @max-[24rem]/step-title:text-lg">
              专利检索结果
              <span aria-live="polite" className="text-sm font-normal tracking-normal text-muted-foreground @max-[24rem]/step-title:text-xs">{remote.loading ? "…" : visibleCount.toLocaleString()} 篇</span>
            </h2>
            <div className="ml-auto flex items-center gap-2 text-sm @max-[24rem]/step-title:gap-1">
              {taskId && onRound && <SearchRounds taskId={taskId} onOpen={onRound} busy={busy}
                onCompare={snapshot ? against => update({ ...initialResults, channel: "all", resultFilter: undefined, against }) : undefined} />}
              {onFavorite && <Favorites items={favorites} selected={ids} onToggle={item => toggle(item.id, item)}
                conversationId={conversationId} busy={busy} onRemove={onFavorite} />}
            </div>
          </div>
          {counts && <p className="text-balance text-sm leading-6 text-muted-foreground tabular-nums @max-[24rem]/step-title:text-xs" aria-label="本次检索统计">
            <span className="inline-block">本次共检索到 <strong className="font-semibold text-foreground">{counts.total.toLocaleString()}</strong> 篇专利，</span>
            <span className="inline-block">其中检索式命中 <strong className="font-semibold text-foreground">{counts.keyword.toLocaleString()}</strong> 篇，</span>
            <span className="inline-block">语义检索命中 <strong className="font-semibold text-foreground">{counts.semantic.toLocaleString()}</strong> 篇，</span>
            <span className="inline-block">双路命中 <strong className="font-semibold text-foreground">{counts.both.toLocaleString()}</strong> 篇。</span>
          </p>}
          <ResultSourceFilter detailed {...sourceControls}>
            <label className="flex h-10 min-w-0 flex-[2_1_0] items-center gap-2 rounded-lg border bg-card px-3 focus-within:ring-2 focus-within:ring-ring/30">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <input type="search" aria-label="筛选本次结果" placeholder="筛选标题、公开号、申请人或摘要" value={filter}
                maxLength={2000} className="h-full w-full min-w-0 bg-transparent text-sm outline-none" onChange={event => {
                  update({ filter: event.target.value, page: 1 });
                  scrollToResults();
                }} />
            </label>
          </ResultSourceFilter>
        </header>
        {currentView.against && <p className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          仅展示当前轮次相对所选记录新增的文献
          <button type="button" className="text-primary hover:underline" onClick={() => update({ against: undefined, page: 1 })}>结束对比</button>
        </p>}
        {snapshot?.status === "ready" && !total && !snapshot.layers?.expanded && state.manualSearch?.formulaLabels?.connector === "AND" &&
          <p className="mt-2 text-sm text-muted-foreground">组合未匹配到专利。可返回检索条件，减少 IPC 限定或改用 OR 逐特征检索。</p>}
        {!snapshot && total > items.length && <p className="mt-1 text-xs text-muted-foreground">本次共匹配 {total.toLocaleString()} 篇，展示排序靠前的 {items.length} 篇。可缩小检索范围。</p>}
        <ReportLoading />
        <ReportSearchGuidance plan={state.retrievalPlan} warnings={warnings} />
        {filters.length > 0 && <ul aria-label="本次筛选条件" className="mt-3 flex flex-wrap gap-2 text-sm">
          {filters.map(label => <li key={label} className="max-w-full rounded-lg border bg-card px-3 py-1.5 break-words">{label}</li>)}
        </ul>}
        <div className="min-w-0">
          {remote.loading && <p className="py-8 text-center text-sm text-muted-foreground" role="status">正在读取检索结果…</p>}
          {remote.error && <p role="alert" className="py-6 text-center text-sm">{remote.error} <Button variant="outline" size="sm" onClick={remote.retry}>重试</Button></p>}
          {!remote.loading && !remote.error && !shown.length && <div className="space-y-2 px-4 py-12 text-center">
            <p className="font-medium">{items.length || snapshot?.layers?.expanded ? "当前范围没有符合筛选条件的专利" : "本次没有检索到可选专利"}</p>
            <p className="text-sm text-muted-foreground">{snapshot?.layers?.expanded && !filter.trim() && !onlySelected
              ? "请查看扩展线索或切换至全部结果。" : items.length ? "请清空筛选或关闭「只看已选」。" : "可调整检索式、放宽筛选条件，或在「生成报告」中补充文献。"}</p>
          </div>}
          <ul className="divide-y">
            {shown.map(patent => {
              const checked = ids.includes(patent.id);
              const starred = favorites.some(item => item.id === patent.id);
              const snippet = patent.matchedSnippets?.abstract?.[0];
              const number = formatPatentPublicationNumber(patent);
              const href = patentReportDetailHref(patent.id, conversationId);
              return (
                <li key={patent.id} className={cn("flex items-start gap-3 rounded-xl px-2 py-5 transition-colors sm:gap-4 sm:px-4", checked && "bg-accent/60")}>
                  <input type="checkbox" className="mt-1 size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed" checked={checked}
                    aria-label={`选择专利 ${number} ${patent.title}`} disabled={busy} onChange={() => toggle(patent.id, patent)} />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <h3 className="font-semibold leading-6 [overflow-wrap:anywhere] sm:text-lg">
                      <a href={href} target="_blank" rel="noopener noreferrer" className="hover:text-primary hover:underline">{patent.title || number}</a>
                    </h3>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-muted-foreground">
                      <span className="font-mono text-foreground">{number}</span>
                      {patent.applicant && <span>{patent.applicant}</span>}
                      {patent.pubDate && <span>公开日 {patent.pubDate}</span>}
                    </div>
                    {patent.appDate && <p className="text-xs text-muted-foreground">申请日 {patent.appDate}</p>}
                    {snippet && !onlySelected && <p className="border-l-2 border-primary/40 pl-3 text-sm leading-6 [overflow-wrap:anywhere]">{snippet}</p>}
                    {!snippet && patent.abstract && <p className="line-clamp-3 text-[15px] leading-7 [overflow-wrap:anywhere]">{patent.abstract}</p>}
                    <PassageEvidence passage={patent.passage} />
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {sources.filter(source => patent.retrievalRouteIds?.includes(source.id)).map(source => {
                        const type = source.method === "keywords" || source.method === "ipc" || source.method === "keywords_ipc" ? source.method : undefined;
                        const method = source.method === "semantic" ? "semantic" : "formula";
                        const label = [source.label, type ? formulaTypeLabels[type] : method === "semantic" ? "语义" : "检索式"].filter(Boolean).join(" · ");
                        const routeId = source.formulaId ?? source.id;
                        const pressed = activeFilter?.routeId === routeId && activeFilter.method === method && activeFilter.formulaType === type;
                        return <button type="button" key={source.id} aria-pressed={pressed} title={source.formula || label} disabled={busy}
                          className="rounded-md bg-accent px-2 py-1 text-primary hover:underline aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                          onClick={() => changeSource(pressed ? {} : { routeId, method, formulaType: type })}>{label}</button>;
                      })}
                      {patent.ipcCodes.map(code => <IpcCodeBadge key={code} code={code} lookup={ipcLookup} />)}
                      <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
                        {onFavorite && <button type="button" aria-pressed={starred} disabled={busy || (!starred && favorites.length >= 100)}
                          aria-label={(starred ? "取消收藏 " : "收藏 ") + number} className="inline-flex min-h-8 items-center gap-1 text-sm text-primary disabled:opacity-50"
                          onClick={() => onFavorite(patent)}><Star className={cn("size-4", starred && "fill-current")} />{starred ? "已收藏" : "收藏"}</button>}
                        {onSimilar && patent.abstract && <button type="button" className="min-h-8 text-sm text-primary hover:underline"
                          disabled={busy} onClick={() => onSimilar(patent)}>找相似</button>}
                        {taskId && <RelatedDocuments id={patent.id} conversationId={conversationId} />}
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
            <span aria-live="polite">{current} / {pageCount}</span>
            <Button variant="outline" size="sm" disabled={current === pageCount || (remote.enabled && !remote.page?.next)} onClick={() => changePage(current + 1)}>下一页<ChevronRight /></Button>
          </div>}
        </div>
      </section>
      <aside aria-label="已选专利" className="@container/selection sticky bottom-0 z-10 space-y-2 rounded-t-xl border bg-card px-2 py-3 shadow-sm sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2 @max-[22rem]/selection:gap-1 @max-[22rem]/selection:[&_svg]:hidden @max-[22rem]/selection:[&_button]:px-1.5 @max-[22rem]/selection:[&_button]:text-xs">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" className="px-1 sm:px-3">
                <ListChecks /><span aria-live="polite">已选 {selected.length} 篇</span><ChevronUp />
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
          {(selected.length > 0 || onlySelected) && <Button variant={onlySelected ? "secondary" : "ghost"} size="sm" aria-pressed={onlySelected}
            className="px-1 text-xs sm:px-3 sm:text-sm" onClick={() => {
              update({ onlySelected: !onlySelected, page: 1, ...(options ? { channel: "all", resultFilter: undefined, filter: "", against: undefined } : {}) });
              scrollToResults();
            }} aria-label={`只看已选 (${selected.length})`}>只看已选</Button>}
          <Button className="ml-auto" disabled={!selected.length || busy} onClick={onContinue}>带入报告<ArrowRight /></Button>
        </div>
      </aside>
    </div>
  );
}
