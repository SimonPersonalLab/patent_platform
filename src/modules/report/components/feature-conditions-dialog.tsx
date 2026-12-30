"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useCallback, useEffect, useRef, useState } from "react";
import { formulaEntries } from "@/modules/patent-search/domain/formula-set";
import { FormulaPreview } from "./formula-preview";
import { Check, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { fieldNames, formulaFieldRows, scopeFor } from "@/modules/patent-search/domain/keyword-scopes";
import { KeywordFieldTable } from "@/modules/patent-search/components/keyword-field-dialog";
import {
  activeKeywords, availableModes, configureModes, reportFormulaSet, withFormulaDefaults, renameReportTerm, addedReportKeywords, featureIpcOptions, selectFeatureIpc, addReportKeywords, applyReportFormula, readReportFormula,
  rememberReportTerms, removeReportTerm, removeReportTerms, reportFeatureFormula, reportKeywordGroups,
  reportKeywordLimit, reportSearchMode, resetReportTerms, setReportKeywordScopes, toggleReportExpansion,
} from "../domain/report-keyword-formula";
import { ReportFeatureFormulaEditor } from "./report-feature-formula-editor";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { buildFeatureTree } from "../domain/feature-tree";
import { AddTermPopover, RemovalChoice } from "./report-term-controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";

import { IpcCodeBadge, useIpcMeanings } from "@/modules/patent-search/components/ipc-code-editor";
import { IpcCandidateRequest } from "@/modules/patent-search/components/ipc-recommendations";
import { Button } from "@/shared/ui/button";

const expansionLabels = { SYNONYM: "同义词", COORDINATE: "同位词", BROADER: "上位词", NARROWER: "下位词", RELATED: "关联词", ENGLISH: "英文词", ABBREVIATION: "缩写" } as const;
type Expansion = { term: string; relation: keyof typeof expansionLabels };

type Route = RetrievalPlan["routes"][number];
function missingIpcKeywords(route: Route) {
  return addedReportKeywords(route).filter(word => !route.ipcSuggestions?.some(item => item.keyword === word));
}
type EditorProps = {
  plan: RetrievalPlan;
  disabled?: boolean;
  onChange: (plan: RetrievalPlan) => void;
  initialId?: string;
  labelsById?: Record<string, string>;
};

// 切换特征只切换当前编辑项，所有临时改动在应用后一次性提交。
export function FeatureConditionsDialog({ plan, disabled, onChange, initialId, labelsById }: EditorProps) {
  const [draft, setDraft] = useState<RetrievalPlan | null>(null);
  const [id, setId] = useState("");
  const [page, setPage] = useState("keywords");
  const [pending, setPending] = useState(false);
  const [ipcOrders, setIpcOrders] = useState<Record<string, string[]>>({});
  const [failed, setFailed] = useState<Record<string, string[]>>({});
  const [error, setError] = useState("");
  const current = draft?.routes.find(route => route.id === id);
  const feature = draft?.features.find(item => item.id === current?.featureId);
  const receiveIpc = useCallback((routeId: string, keyword: string, codes: string[], unverified: boolean) => {
    setDraft(prev => {
      const route = prev?.routes.find(item => item.id === routeId);
      if (!prev || !route || !missingIpcKeywords(route).includes(keyword)) return prev;
      const ipcSuggestions = [...(route.ipcSuggestions ?? []), { keyword, codes, unverified }];
      return { ...prev, routes: prev.routes.map(item => item === route ? { ...route, ipcSuggestions } : item) };
    });
  }, []);
  const failIpc = useCallback((routeId: string, keyword: string) => {
    setFailed(prev => ({ ...prev, [routeId]: [...(prev[routeId] ?? []), keyword] }));
  }, []);
  // 只为已打开的特征补全候选，切换标签或特征时保留进行中的请求。
  const requests = draft?.routes.flatMap(route => {
    if (!Object.hasOwn(ipcOrders, route.id)) return [];
    const keywords = missingIpcKeywords(route).filter(word => !failed[route.id]?.includes(word));
    if (!keywords.length) return [];
    const text = draft.features.find(item => item.id === route.featureId)?.text ?? "";
    const objectMethod = route.concepts?.filter(item => ["技术对象", "核心部件", "技术手段", "具体结构"].includes(item.role))
      .map(item => item.term).join(" ").slice(0, 400) || undefined;
    return keywords.map(keyword => ({ routeId: route.id, keyword, featureText: text, objectMethod }));
  }) ?? [];
  const labels = buildFeatureTree(plan).displayIds;
  const name = (item: Route) => item.purpose === "TOPIC" ? "原始关键词" : labelsById?.[item.id] || (plan.targetStructure && labels.get(item.featureId || "")) || item.featureId || item.label;
  function apply() {
    if (!draft || pending) return;
    try {
      for (const route of draft.routes) {
        if (plan.routes.includes(route)) continue;
        const formula = reportFeatureFormula(route);
        if (!formula) throw new Error(name(route) + " 请补充关键词或 IPC 分类号");
        readReportFormula(formula, reportKeywordLimit(route), true);
        const set = reportFormulaSet(route);
        if (set) for (const entry of formulaEntries(set)) readReportFormula(entry.formula, reportKeywordLimit(route), true);
      }
      onChange(draft);
      setDraft(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "请检查检索条件"); }
  }
  return <Dialog open={!!draft} onOpenChange={open => {
    if (!open) { setDraft(null); return; }
    setDraft(withFormulaDefaults(plan));
    setFailed({});
    const first = plan.routes.find(item => item.id === initialId) ?? plan.routes[0];
    setIpcOrders(first ? { [first.id]: featureIpcOptions(first) } : {});
    setId(first?.id ?? "");
    setPending(false); setPage("keywords"); setError("");
  }}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" size="sm" disabled={disabled || !plan.routes.length}>
        <SlidersHorizontal aria-hidden />编辑检索条件
      </Button>
    </DialogTrigger>
    {requests.map(request => <IpcCandidateRequest key={JSON.stringify([request.routeId, request.keyword])}
      {...request} onComplete={receiveIpc} onFailure={failIpc} />)}
    {draft && current && feature && <DialogContent onEscapeKeyDown={event => { if (pending) event.preventDefault(); }}
      className="flex h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] min-w-0 flex-col gap-3 overflow-hidden p-4 sm:h-[min(92dvh,52rem)] sm:max-w-[min(94vw,62rem)] sm:gap-4 sm:p-6 [@media(max-height:540px)]:h-[calc(100dvh-0.5rem)] [@media(max-height:540px)]:gap-1.5 [@media(max-height:540px)]:p-3 [@media(max-height:360px)]:!gap-1 [@media(max-height:360px)]:!py-1 [@media(max-height:360px)]:[&_select]:!h-8 [@media(max-height:360px)]:[&_button]:!h-7">
      <div className="flex min-w-0 shrink-0 flex-col gap-3 [@media(max-height:540px)]:flex-row [@media(max-height:540px)]:items-center [@media(max-height:540px)]:pr-8">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle>编辑检索条件</DialogTitle>
          <DialogDescription className="sr-only">按技术特征调整关键词、IPC 分类号和检索字段。</DialogDescription>
        </DialogHeader>
        {draft.routes.length > 1 ? <label className="flex min-w-0 items-center gap-2 text-sm [@media(max-height:540px)]:flex-1">
          <span className="text-muted-foreground">技术特征</span>
          <select aria-label="技术特征" className="h-10 min-w-0 flex-1 rounded-lg border bg-card px-2 text-sm"
            disabled={pending} value={id} onChange={e => {
              const next = draft.routes.find(item => item.id === e.target.value);
              if (!next) return;
              setIpcOrders(prev => Object.hasOwn(prev, next.id) ? prev : { ...prev, [next.id]: featureIpcOptions(next) });
              setId(next.id);
              setError("");
            }}>
            {draft.routes.map(item => <option key={item.id} value={item.id}>
              {name(item)}　{draft.features.find(f => f.id === item.featureId)?.text}
            </option>)}
          </select>
        </label> : <p className="max-h-[10dvh] min-w-0 overflow-y-auto text-sm font-medium [overflow-wrap:anywhere]">{name(current)}　{feature.text}</p>}
      </div>
      <ConditionEditor key={current.id} route={current} feature={feature} displayId={name(current)}
        disabled={!!disabled} page={page} onPage={setPage} onPending={setPending} ipcOrder={ipcOrders[current.id]}
        ipcLoading={requests.some(request => request.routeId === id)} ipcFailed={!!failed[id]?.length}
        onRetryIpc={() => setFailed(prev => ({ ...prev, [id]: [] }))}
        onRoute={next => {
          setError("");
          if (failed[id]?.length) {
            const missing = missingIpcKeywords(next);
            setFailed(prev => ({ ...prev, [id]: prev[id].filter(word => missing.includes(word)) }));
          }
          setIpcOrders(prev => ({ ...prev, [next.id]: featureIpcOptions(next, featureIpcOptions(current, prev[next.id])) }));
          setDraft(prev => prev && ({ ...prev, routes: prev.routes.map(item => item.id === next.id ? next : item) }));
        }} />
      {error && <p role="alert" className="max-h-16 shrink-0 overflow-y-auto text-sm text-destructive">{error}</p>}
      <DialogFooter className="shrink-0 flex-row justify-end">
        <Button type="button" variant="outline" onClick={() => setDraft(null)}>取消</Button>
        <Button type="button" disabled={pending || disabled} onClick={apply}>应用修改</Button>
      </DialogFooter>
    </DialogContent>}
  </Dialog>;
}

function ConditionEditor({ route: saved, feature, displayId, disabled, page, onPage, onRoute, onPending, ipcOrder, ipcLoading, ipcFailed, onRetryIpc }: {
  route: Route; feature: RetrievalPlan["features"][number]; displayId: string;
  disabled: boolean; page: string; onPage: (page: string) => void; onRoute: (route: Route) => void;
  onPending: (value: boolean) => void; ipcOrder?: string[];
  ipcLoading: boolean; ipcFailed: boolean; onRetryIpc: () => void;
}) {
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [formulaEditing, setFormulaEditing] = useState(false);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const [removal, setRemoval] = useState<{ keywords: string[]; ipcCodes: string[] } | null>(null);
  const selectedCount = removal ? removal.keywords.length + removal.ipcCodes.length : 0;
  const controlsDisabled = disabled || formulaEditing || !!removal;
  // 编辑词项时按可用条件操作，检索式勾选独立保存，避免切换类型时清掉已选分类号。
  const route: Route = saved.searchModes ? { ...saved, searchModes: undefined,
    searchMode: saved.ipcCodes.length ? saved.keywords.length ? "keywords_ipc" : "ipc" : "keywords" } : saved;
  const changeTerms = (next: Route, choices = saved.searchModes) => {
    const available = availableModes(next);
    if (!available.length) throw new Error("请至少选择一个关键词或 IPC 分类号");
    if (next.formulaMode !== "manual" && available.length > availableModes(saved).length) choices = available;
    const updated = configureModes(next, choices);
    onRoute(rememberReportTerms(saved, updated));
    setMessage(null);
  };
  const editTerms = (update: () => typeof route) => {
    try { changeTerms(update()); }
    catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "无法更新检索条件" });
    }
  };
  const [separateTerms, setSeparateTerms] = useState<string[]>([]);
  const expansionRequest = useRef<AbortController | null>(null);
  const expansionCache = useRef(new Map<string, Expansion[]>());
  const [expansion, setExpansion] = useState<{ index: number; sourceTerm: string; candidates?: Expansion[]; error?: string } | null>(null);
  useEffect(() => {
    expansionCache.current.clear();
    setExpansion(null);
    return () => expansionRequest.current?.abort();
  }, [feature.text]);
  const groups = normalizeKeywordGroups(route.keywords, reportKeywordGroups(route));
  const keywordLimit = reportKeywordLimit(route);
  const requestExpansion = async (index: number, sourceTerm: string, retry = false) => {
    expansionRequest.current?.abort();
    if (!retry && expansion?.sourceTerm === sourceTerm) { setExpansion(null); return; }
    const keywords = groups[index]?.keywords;
    if (!keywords?.length) return;
    const selection = { index, sourceTerm };
    // 已选候选会进入当前 OR 组。重开时沿用原列表，保证能再次点击撤销。
    const cacheKey = JSON.stringify([feature.text, sourceTerm]);
    const cached = expansionCache.current.get(cacheKey);
    if (!retry && cached) { setExpansion({ ...selection, candidates: cached }); return; }
    const controller = new AbortController();
    expansionRequest.current = controller;
    setExpansion(selection);
    try {
      const response = await fetch("/api/report/keyword-expansions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feature: feature.text, keywords }), signal: controller.signal,
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "拓展词生成失败，请重试。");
      if (!controller.signal.aborted) {
        const candidates = (payload.candidates as Expansion[]).filter(item => !keywords.includes(item.term));
        expansionCache.current.set(cacheKey, candidates);
        setExpansion({ ...selection, candidates });
      }
    } catch (error) {
      if (!controller.signal.aborted) setExpansion({ ...selection, error: error instanceof Error ? error.message : "拓展词生成失败，请重试。" });
    }
  };
  const formula = reportFeatureFormula(saved);
  const set = reportFormulaSet(saved);
  const searchMode = reportSearchMode(route);
  const ipcOptions = featureIpcOptions(route, ipcOrder);
  const activeIpc = searchMode === "keywords" ? [] : route.ipcCodes;
  const chooseIpc = (code: string, checked: boolean) => selectFeatureIpc({ ...route, ipcPolicy: "strict" }, code, checked);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setMessage({ tone: "success", text: "已复制检索式" }); }
    catch { setMessage({ tone: "error", text: "复制失败，可在文本框中手动复制" }); }
  };
  const scopes = route.formulaMode === "manual" && searchMode !== "ipc" ? formulaFieldRows(formula) : route.keywordScopes;
  const fieldRows = activeKeywords(route).map(keyword => ({ keyword, fields: scopeFor(scopes, keyword) }));
  const fieldLabels = new Map(fieldRows.map(({ keyword, fields }) => [keyword, fields.map(code => fieldNames[code]).join("·")]));
  const closeExpansion = () => {
    expansionRequest.current?.abort();
    setExpansion(null);
  };
  const reset = () => {
    closeExpansion();
    expansionCache.current.clear();
    setMessage(null);
    onRoute(configureModes(resetReportTerms(saved)));
  };
  const toggleRemoval = (field: "keywords" | "ipcCodes", value: string) => {
    setRemoval(current => {
      if (!current) return null;
      const items = current[field];
      return { ...current, [field]: items.includes(value) ? items.filter(item => item !== value) : [...items, value] };
    });
  };
  const endRemoval = () => {
    setRemoval(null);
    onPending(false);
    requestAnimationFrame(() => removeTrigger.current?.focus({ preventScroll: true }));
  };
  const confirmRemoval = () => {
    if (!removal || !selectedCount || disabled) return;
    try {
      changeTerms(removeReportTerms(route, removal));
      endRemoval();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "无法移除所选条件" });
    }
  };
  const [ipcVisited, setIpcVisited] = useState(page === "ipc");
  const ipcLookup = useIpcMeanings(ipcVisited ? ipcOptions : []);
  const addedKeywords = formulaEditing ? [] : addedReportKeywords(route);
  return <>
    <Tabs value={page} onValueChange={next => {
      if (next === "ipc") setIpcVisited(true);
      setMessage(null);
      onPage(next);
    }}
      className={formulaEditing ? "hidden" : "min-h-0 min-w-0 flex-1 gap-2 overflow-hidden sm:gap-3 [@media(max-height:540px)]:gap-1"} aria-label={displayId + " 技术特征检索"}
      onKeyDown={event => {
        if (removal && event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); endRemoval();
        }
      }}>
      <TabsList className="w-full shrink-0">
        <TabsTrigger disabled={controlsDisabled} value="keywords">关键词</TabsTrigger>
        <TabsTrigger disabled={controlsDisabled} value="ipc">IPC 分类号</TabsTrigger>
        <TabsTrigger disabled={controlsDisabled} value="fields">检索字段</TabsTrigger>
      </TabsList>
      <div className={`flex shrink-0 flex-wrap items-center justify-between gap-2 ${page === "fields" ? "[@media(max-height:540px)]:sr-only" : ""}`}>
        <span className="text-xs text-muted-foreground">
          {removal ? "选择要移除的项目" : page === "keywords" ? "点击关键词拓展" :
            page === "ipc" ? ipcLoading ? "更新中…" : activeIpc.length ? "已选 " + activeIpc.length + " 项" : "不限 IPC" : "默认全文，多选匹配任一字段"}
        </span>
        {page === "keywords" && !removal && groups.length > 1 && route.formulaMode !== "manual" &&
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">组间关系
            <select aria-label="组间关系" className="h-8 rounded-md border bg-card px-2 text-foreground" value={route.groupConnector ?? "AND"}
              disabled={controlsDisabled} onChange={e => editTerms(() => ({ ...route, groupConnector: e.target.value === "OR" ? "OR" : "AND" }))}>
              <option value="AND">AND</option><option value="OR">OR</option>
            </select>
          </label>}
        {page !== "fields" && (removal ? (
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" autoFocus onClick={endRemoval}>取消移除</Button>
            <Button type="button" size="sm" variant="destructive" className="min-w-32" disabled={!selectedCount || disabled} onClick={confirmRemoval}>
              移除所选{selectedCount ? `（${selectedCount}）` : ""}
            </Button>
          </div>
        ) : (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1 max-sm:[&_button]:px-0.5 max-sm:[&_button]:text-xs">
            {page === "keywords" ? <AddTermPopover kind="keyword" displayId={displayId} disabled={controlsDisabled}
              onAdd={value => changeTerms(addReportKeywords(route, value))} /> :
            <AddTermPopover kind="ipc" displayId={displayId} disabled={controlsDisabled}
              onAdd={value => changeTerms(chooseIpc(value, true))} />}
            <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-border" />
            <Button ref={removeTrigger} type="button" size="sm" variant="ghost" className="text-muted-foreground hover:text-destructive"
              disabled={controlsDisabled || !(page === "ipc" ? ipcOptions.length : route.keywords.length)}
              onClick={() => {
                closeExpansion();
                setMessage(null);
                setRemoval({ keywords: [], ipcCodes: [] }); onPending(true);
              }}>移除</Button>
          </div>
        ))}
      </div>
      <TabsContent value="keywords" className="min-h-0 min-w-0 overflow-y-auto overscroll-contain px-0.5 pb-1">
        <div className="space-y-3 text-sm" aria-label={displayId + " 关键词分组"}>
          {groups.length ? <div className="flex min-w-0 flex-wrap items-center gap-2">
            {groups.map((group, index) => (
              <div key={group.keywords[0]} role="group" aria-label={group.keywords.join(` ${group.operator} `)}
                className={`flex min-w-0 max-w-full flex-wrap items-center ${removal ? "gap-2" : "rounded-md bg-accent px-1 font-medium text-primary"}`}>
                {group.keywords.map((word, position) => (
                  <span key={word} className="inline-flex min-w-0 max-w-full items-center">
                    {position > 0 && <span className={removal ? "mr-2 text-xs text-muted-foreground" : "shrink-0"}>{group.operator}</span>}
                    {removal ? (
                      <RemovalChoice value={word} selected={removal.keywords.includes(word)} disabled={disabled}
                        onToggle={() => toggleRemoval("keywords", word)} />
                    ) : <>
                      {route.formulaMode !== "manual" &&
                        <input type="checkbox" aria-label={displayId + " 选用关键词 " + word} className="ml-1 size-4 shrink-0 accent-primary"
                          disabled={controlsDisabled} checked={!route.inactiveKeywords?.includes(word)}
                          onChange={event => editTerms(() => ({ ...route, inactiveKeywords: event.target.checked
                            ? route.inactiveKeywords?.filter(item => item !== word) : [...(route.inactiveKeywords ?? []), word] }))} />}
                      <Button type="button" variant="ghost" size="sm"
                        title={expansion?.sourceTerm === word ? "收起语义扩展" : "查看语义扩展"}
                        aria-label={word} aria-description={fieldLabels.get(word) || "全文"}
                        aria-expanded={expansion?.sourceTerm === word} disabled={controlsDisabled}
                        onClick={() => void requestExpansion(index, word)}
                        className="h-auto min-h-8 min-w-0 max-w-full shrink px-1.5 py-1.5 whitespace-normal text-primary hover:bg-primary/10 hover:text-primary [overflow-wrap:anywhere]">
                        <span className="min-w-0">{word}</span>
                        {fieldLabels.get(word) && <span className="border-l border-primary/25 pl-1.5 text-xs font-normal">{fieldLabels.get(word)}</span>}
                      </Button>
                      <AddTermPopover kind="keyword" editValue={word} displayId={displayId} disabled={controlsDisabled}
                        onAdd={value => { changeTerms({ ...renameReportTerm(route, "keyword", word, value),
                          inactiveKeywords: route.inactiveKeywords?.map(item => item === word ? value.trim() : item) }); closeExpansion(); }} />
                    </>}
                  </span>
                ))}
              </div>
            ))}
          </div> : <p className="text-muted-foreground">暂无关键词</p>}
          {expansion && groups[expansion.index]?.keywords.includes(expansion.sourceTerm) && <div className="space-y-2 rounded-lg border p-3" aria-label="关键词拓展">
            {expansion.error ? <AlertMessage tone="error"><p>{expansion.error}</p><Button type="button" variant="outline" size="sm" disabled={disabled || formulaEditing} onClick={() => void requestExpansion(expansion.index, expansion.sourceTerm, true)}>重试</Button></AlertMessage>
              : !expansion.candidates ? <AlertMessage loading>正在生成拓展词…</AlertMessage>
              : (Object.keys(expansionLabels) as Array<keyof typeof expansionLabels>).map(relation => {
                const candidates = expansion.candidates?.filter(item => item.relation === relation) || [];
                if (!candidates.length) return null;
                return <div key={relation} className="flex flex-wrap items-center gap-2">
                  <span className="w-12 text-muted-foreground">{expansionLabels[relation]}</span>
                  {candidates.map(({ term }) => {
                    const separate = ["RELATED", "BROADER", "NARROWER"].includes(relation);
                    const selected = separate ? separateTerms.includes(term) && addedKeywords.includes(term) : groups[expansion.index].keywords.includes(term);
                    const exists = route.keywords.some(word => word.toLowerCase() === term.toLowerCase());
                    return <Button key={term} type="button" variant={selected ? "default" : "outline"} size="sm"
                      aria-pressed={selected} className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                      disabled={disabled || formulaEditing || (!selected && (route.keywords.length >= keywordLimit || exists))}
                      onClick={() => editTerms(() => {
                        if (!separate) return toggleReportExpansion(route, expansion.sourceTerm, term);
                        const next = selected ? removeReportTerm(route, "keyword", term) : addReportKeywords(route, term, expansion.sourceTerm);
                        setSeparateTerms(selected ? separateTerms.filter(word => word !== term) : [...separateTerms, term]);
                        return next;
                      })}>{selected && <Check aria-hidden="true" />}{term}</Button>;
                  })}
                </div>;
              })}
            {expansion.candidates?.length === 0 && <p className="text-xs text-muted-foreground">暂无可添加的拓展词</p>}
            {expansion.candidates?.length ? <p className="text-xs text-muted-foreground">上位、下位和关联词另分组，其余用 OR。</p> : null}
          </div>}
        </div>
      </TabsContent>
      <TabsContent value="ipc" className="min-h-0 min-w-0 space-y-3 overflow-y-auto overscroll-contain px-0.5 pb-1">
        <div className="flex flex-wrap items-center gap-2 text-sm" aria-label={`${displayId} IPC 中文释义`}>
          {ipcOptions.length > 0 ? <div className="flex min-w-0 flex-wrap gap-2">
            {ipcOptions.map(code => removal ? (
              <RemovalChoice key={code} value={code} ipc selected={removal.ipcCodes.includes(code)} disabled={disabled}
                onToggle={() => toggleRemoval("ipcCodes", code)} />
            ) : <span key={code} className="inline-flex items-center gap-1">
              <input type="checkbox" className="size-4 accent-primary" aria-label={displayId + " 限定 IPC " + code}
                disabled={controlsDisabled || (activeIpc.length >= 10 && !activeIpc.includes(code))} checked={activeIpc.includes(code)}
                onChange={event => editTerms(() => chooseIpc(code, event.target.checked))} />
              <IpcCodeBadge code={code} lookup={ipcLookup} side="bottom" />
              <AddTermPopover kind="ipc" editValue={code} displayId={displayId} disabled={controlsDisabled}
                onAdd={value => changeTerms(renameReportTerm(route, "ipc", code, value))} />
            </span>)}
          </div> : !ipcLoading && <span className="text-muted-foreground">暂无分类号</span>}
        </div>
        {ipcFailed && <div role="status" className="text-xs text-muted-foreground">
          部分分类号未更新
          <Button type="button" size="sm" variant="ghost" disabled={controlsDisabled} onClick={onRetryIpc}>重试推荐</Button>
        </div>}
        {route.ipcSuggestions?.some(item => item.unverified && item.codes.length) &&
          <p className="text-xs text-muted-foreground">部分推荐未经字典核实，请核对。</p>}
        {activeIpc.length >= 10 && <p className="text-xs text-muted-foreground">最多可选 10 个分类号</p>}
      </TabsContent>
      <TabsContent value="fields" className="min-h-0 min-w-0">
        {searchMode === "ipc" || !fieldRows.length ? <p className="text-sm text-muted-foreground">请先添加关键词</p> :
          <KeywordFieldTable fill disabled={controlsDisabled} rows={fieldRows} onChange={rows => editTerms(() => setReportKeywordScopes(route, [...rows, ...(route.keywordScopes ?? []).filter(row => route.inactiveKeywords?.includes(row.keyword))]))} />}
      </TabsContent>
    </Tabs>
    <div className={formulaEditing ? "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain" : "min-w-0 shrink-0 space-y-2"}>
      <ReportFeatureFormulaEditor formula={formula} keywordLimit={keywordLimit} label={displayId} disabled={disabled || !!removal}
        preview={<FormulaPreview route={saved} displayId={displayId} disabled={controlsDisabled} copy={copy}
          onChoices={choices => {
            if (!choices.length) return setMessage({ tone: "error", text: "请至少选择一种检索式类型" });
            changeTerms(route, choices);
          }} onAuto={() => editTerms(() => ({ ...route, formulaMode: "auto", inactiveKeywords: undefined }))} />}
        toolbar={<>
          <span className="text-sm font-medium">当前检索式</span>
          {route.initialTerms && <Button type="button" variant="ghost" size="sm" disabled={controlsDisabled} onClick={reset}>
            <RotateCcw aria-hidden />重置
          </Button>}
          <Button type="button" variant="ghost" className="ml-auto text-primary" size="sm" disabled={!formula || formulaEditing} onClick={() => void copy(formula)}>{set && set.modes.length > 1 ? "复制合并式" : "复制检索式"}</Button>
        </>}
        onStart={() => { closeExpansion(); setMessage(null); setFormulaEditing(true); onPending(true); }}
        onSave={value => { if (value.trim() !== formula) changeTerms(applyReportFormula({ ...route, inactiveKeywords: undefined }, value)); expansionCache.current.clear(); setFormulaEditing(false); onPending(false); }}
        onCancel={() => { setFormulaEditing(false); onPending(false); }} />

      {message && <p role={message.tone === "error" ? "alert" : "status"} className={`max-h-14 overflow-y-auto text-xs ${message.tone === "error" ? "text-destructive" : "text-muted-foreground"}`}>{message.text}</p>}
    </div>
  </>;
}
