"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, Layers3, FileText, RotateCcw } from "lucide-react";
import { queryFeatures } from "../domain/feature-query-scope";
import { featureWarnings } from "../domain/feature-warnings";
import { buildFeatureTree, formatFeatureReferences } from "../domain/feature-tree";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import {
  addedReportKeywords, addReportIpc, addReportKeywords, applyReportFormula, readReportFormula,
  rememberReportTerms, removeReportTerm, removeReportTerms, reportFeatureFormula, reportKeywordGroups,
  reportKeywordLimit, reportSearchMode, resetReportTerms, setReportSearchMode, toggleReportExpansion,
} from "../domain/report-keyword-formula";
import { ReportFeatureFormulaEditor } from "./report-feature-formula-editor";
import { ReportFeatureEvidence } from "./report-feature-evidence";
import { parsePatentFormula } from "@/modules/patent-search/domain/formula";
import { AddTermPopover, RemovalChoice } from "./report-term-controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";

import { IpcCodeBadge, useIpcMeanings } from "@/modules/patent-search/components/ipc-code-editor";
import type { WordEvidence } from "@/modules/patent-search/server/services/keyword-recommendation/evidence";
import { KeywordEvidence } from "@/modules/patent-search/components/keyword-evidence";
import { IpcRecommendationRows, RecommendationEvidence } from "@/modules/patent-search/components/ipc-recommendations";
import { Button } from "@/shared/ui/button";

const expansionLabels = { SYNONYM: "同义词", COORDINATE: "同位词", BROADER: "上位词", NARROWER: "下位词", RELATED: "关联词", ENGLISH: "英文词", ABBREVIATION: "缩写" } as const;
type Expansion = { term: string; relation: keyof typeof expansionLabels; evidence?: WordEvidence };

export function isFeatureRouteReady(route: RetrievalPlan["routes"][number], features: RetrievalPlan["features"]) {
  const keywordLimit = reportKeywordLimit(route);
  try {
    const formula = reportFeatureFormula(route);
    if (route.formulaMode === "manual") readReportFormula(formula, keywordLimit, true);
    else parsePatentFormula(formula);
  } catch { return false; }
  return !!features.find(feature => feature.id === route.featureId)?.text.trim() && (reportSearchMode(route) === "ipc" || route.keywords.length > 0) && route.keywords.length <= keywordLimit && route.keywords.every(word => word.length <= 100) && route.ipcCodes.length <= 10 && (reportSearchMode(route) === "keywords" || route.ipcCodes.length > 0);
}

export function isFeatureSearchReady(plan: RetrievalPlan | null) {
  if (!plan) return false;
  const features = queryFeatures(plan);
  return features.length > 0 && plan.routes.length === features.length && plan.routes.every(route => isFeatureRouteReady(route, features));
}

function FeatureQuery({ route, feature, structured, units = [], displayId = "待核对", onRoute, onText, onDelete, disabled, ipcLookup, sourceText, children, view = "both" }: {
  route: RetrievalPlan["routes"][number]; feature: RetrievalPlan["features"][number];
  displayId?: string;
  structured?: NonNullable<RetrievalPlan["targetStructure"]>["features"][number];
  units?: NonNullable<NonNullable<RetrievalPlan["targetStructure"]>["technicalUnitReview"]>["units"];
  onRoute: (route: RetrievalPlan["routes"][number]) => void; onText: (text: string) => void; onDelete?: () => void; disabled: boolean;
  ipcLookup: ReturnType<typeof useIpcMeanings>;
  sourceText?: string;
  children?: React.ReactNode;
  view?: "feature" | "query" | "both";
}) {
  const backup = useRef(route);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [formulaEditing, setFormulaEditing] = useState(false);
  const removeTrigger = useRef<HTMLButtonElement>(null);
  const [removal, setRemoval] = useState<{ keywords: string[]; ipcCodes: string[] } | null>(null);
  const selectedCount = removal ? removal.keywords.length + removal.ipcCodes.length : 0;
  const controlsDisabled = disabled || formulaEditing || !!removal;
  const changeTerms = (next: typeof route) => {
    onRoute(rememberReportTerms(route, next));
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
  // A single extracted unit can also be the entire feature. Show its evidence once.
  const normalizeText = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "").replace(/[。.!！?？;；]+$/u, "");
  const citationKey = (citation: { sourceId: string; quote: string }) =>
    JSON.stringify([citation.sourceId, normalizeText(citation.quote)]);
  const citations = [...new Map([
    ...(structured?.citations || []),
    ...units.flatMap(unit => unit.references),
  ].map(citation => [citationKey(citation), citation])).values()];
  const formula = reportFeatureFormula(route);
  const searchMode = reportSearchMode(route);
  const closeExpansion = () => {
    expansionRequest.current?.abort();
    setExpansion(null);
  };
  const reset = () => {
    closeExpansion();
    expansionCache.current.clear();
    setMessage(null);
    onRoute(resetReportTerms(route));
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
  const addedKeywords = formulaEditing || view === "feature" ? [] : addedReportKeywords(route);
  const editor = <section onKeyDown={event => {
    if (removal && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      endRemoval();
    }
  }} id={view === "both" ? `feature-query-${route.id}` : undefined} className={view === "feature" ? "space-y-5" : view === "query" ? "min-w-0 space-y-4 border-t pt-3" : "min-w-0 space-y-3 rounded-xl border p-4"} aria-label={`${displayId} 技术特征检索`}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-medium text-muted-foreground">{displayId} {view === "query" ? "关键词与检索式" : structured?.hierarchyLevel === "L1" ? "一级技术特征" : structured?.hierarchyLevel === "L2" ? "二级技术特征" : "技术特征（层级待核对）"}{searchMode !== "ipc" && (!route.keywords.length || route.keywordStatus === "needs_confirmation") && view !== "feature" && <span className="ml-2 text-sm font-normal text-amber-700">{route.keywords.length ? "请确认原文候选词" : "待补充关键词"}</span>}</h3>
    {view === "query" && (removal ? (
      <div className="ml-auto flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" autoFocus onClick={endRemoval}>取消</Button>
        <Button type="button" size="sm" variant="destructive" className="min-w-32" disabled={!selectedCount || disabled} onClick={confirmRemoval}>
          移除所选{selectedCount ? `（${selectedCount}）` : ""}
        </Button>
      </div>
    ) : (
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1 max-sm:[&_button]:px-1 max-sm:[&_button]:text-xs">
        <AddTermPopover kind="keyword" displayId={displayId} disabled={controlsDisabled}
          onAdd={value => changeTerms(addReportKeywords(route, value))} />
        <AddTermPopover kind="ipc" displayId={displayId} disabled={controlsDisabled}
          hint={searchMode === "keywords" && route.keywords.length ? "添加后将使用关键词和本组全部 IPC 分类号检索。" : undefined}
          onAdd={value => changeTerms(addReportIpc(route, value))} />
        <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-border" />
        <Button ref={removeTrigger} type="button" size="sm" variant="ghost" className="text-muted-foreground hover:text-destructive"
          disabled={controlsDisabled || (!route.keywords.length && !route.ipcCodes.length)}
          onClick={() => {
            closeExpansion();
            setMessage(null);
            setRemoval({ keywords: [], ipcCodes: [] });
          }}>移除</Button>
        <Button type="button" size="sm" variant="ghost" className="gap-1 text-muted-foreground"
          disabled={controlsDisabled || !route.initialTerms} title="恢复本特征最初的关键词、IPC 分类号和检索式" onClick={reset}>
          <RotateCcw className="size-3.5" aria-hidden="true" />重置
        </Button>
      </div>
    ))}
    {view !== "query" && onDelete && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={disabled} onClick={onDelete}>删除该特征</Button>}</div>
    {view !== "query" && <>
    {structured?.sourceStatus === "USER_SUPPLIED" && <label className="block space-y-1 text-sm"><span>补充特征内容</span><Textarea aria-label={`${displayId} 补充特征内容`} value={feature.text} maxLength={2000} disabled={disabled} onChange={event => { onText(event.target.value); }} /></label>}
    {(structured || citations.length > 0) && <ReportFeatureEvidence label={displayId} citations={citations} />}
    </>}
    {view !== "feature" && <>
    <div className="space-y-2 text-sm" aria-label={`${displayId} 关键词分组`}>
      {removal ? <p className="text-xs leading-5 text-muted-foreground">选择要移除的关键词或 IPC 分类号，可多选。再次点击取消选中。</p>
        : groups.length > 0 && <p className="text-xs leading-5 text-muted-foreground">
        <span className="mr-2 font-medium text-primary">语义扩展</span>
        点击关键词查看同义词、同位词、上位词和下位词。新增关键词或选用拓展词后，点击推荐的 IPC 分类号即可添加，再次点击取消。
      </p>}
      <div className="flex flex-wrap items-center gap-2">
      <p className="w-20 font-medium text-muted-foreground">关键词</p>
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
                ) : (
                  <Button type="button" variant="ghost" size="sm"
                    title={expansion?.sourceTerm === word ? "收起语义扩展" : "查看语义扩展"}
                    aria-expanded={expansion?.sourceTerm === word} disabled={controlsDisabled}
                    onClick={() => void requestExpansion(index, word)}
                    className="h-auto min-h-8 min-w-0 max-w-full shrink px-1.5 py-1.5 whitespace-normal text-primary hover:bg-primary/10 hover:text-primary [overflow-wrap:anywhere]">
                    <span className="min-w-0">{word}</span>
                  </Button>
                )}
              </span>
            ))}
          </div>
        ))}
      </div> : <p className="text-muted-foreground">暂无关键词</p>}
      </div>
      {!!route.concepts?.length && <details className="space-y-1 text-xs leading-5 text-muted-foreground">
        <summary className="cursor-pointer text-primary">技术概念与原文依据</summary>
        {route.concepts.map(item => <p key={item.term} className="[overflow-wrap:anywhere]">
          <strong className="text-foreground">{item.term} · {item.priority}</strong> · {item.role}　「{item.source}」
        </p>)}
      </details>}
      {expansion && groups[expansion.index]?.keywords.includes(expansion.sourceTerm) && <div className="space-y-2 rounded-lg border p-3" aria-label="关键词拓展">
        {expansion.error ? <AlertMessage tone="error"><p>{expansion.error}</p><Button type="button" variant="outline" size="sm" disabled={disabled || formulaEditing} onClick={() => void requestExpansion(expansion.index, expansion.sourceTerm, true)}>重试</Button></AlertMessage>
          : !expansion.candidates ? <AlertMessage loading>正在生成拓展词…</AlertMessage>
          : (Object.keys(expansionLabels) as Array<keyof typeof expansionLabels>).map(relation => {
            const candidates = expansion.candidates?.filter(item => item.relation === relation) || [];
            return <div key={relation} className="flex flex-wrap items-center gap-2">
              <span className="w-12 text-muted-foreground">{expansionLabels[relation]}</span>
              {candidates.length ? candidates.map(({ term }) => {
                const separate = ["RELATED", "BROADER", "NARROWER"].includes(relation);
                const selected = separate ? separateTerms.includes(term) && addedKeywords.includes(term) : groups[expansion.index].keywords.includes(term);
                const exists = route.keywords.some(word => word.toLowerCase() === term.toLowerCase());
                return <Button key={term} type="button" variant={selected ? "default" : "outline"} size="sm"
                  aria-pressed={selected} className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                  disabled={disabled || formulaEditing || (!selected && (route.keywords.length >= keywordLimit || exists))}
                  onClick={() => editTerms(() => {
                    if (!separate) return toggleReportExpansion(route, expansion.sourceTerm, term);
                    const next = selected ? removeReportTerm(route, "keyword", term) : addReportKeywords(route, term);
                    setSeparateTerms(selected ? separateTerms.filter(word => word !== term) : [...separateTerms, term]);
                    return next;
                  })}>{selected && <Check aria-hidden="true" />}{term}</Button>;
              }) : <span className="text-muted-foreground">暂无</span>}
            </div>;
          })}
        {expansion.candidates?.length ? <p className="text-xs text-muted-foreground">上位词、下位词和关联词作为独立 AND 条件加入。其他候选确认后与原词用 OR 连接，再次点击可移除。</p> : null}
        {expansion.candidates && <KeywordEvidence key={expansion.sourceTerm} selected={route.keywords} entries={expansion.candidates} />}
      </div>}
    </div>
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label={`${displayId} IPC 中文释义`}>
      <p className="w-20 font-medium text-muted-foreground">IPC 分类号</p>
      {route.ipcCodes.length > 0 ? <div className="flex min-w-0 flex-wrap gap-2">
        {route.ipcCodes.map(code => removal ? (
          <RemovalChoice key={code} value={code} ipc selected={removal.ipcCodes.includes(code)} disabled={disabled}
            onToggle={() => toggleRemoval("ipcCodes", code)} />
        ) : <IpcCodeBadge key={code} code={code} lookup={ipcLookup} />)}
      </div> : <span className="text-muted-foreground">暂无分类号</span>}
    </div>
    {route.initialRecommendation && <RecommendationEvidence initial
      result={{ ...route.initialRecommendation, unverified: false }} selected={new Set(route.ipcCodes)}
      disabled={controlsDisabled} onAdd={code => editTerms(() => addReportIpc(route, code))} />}
    {addedKeywords.length > 0 && <IpcRecommendationRows keywords={addedKeywords} featureText={feature.text}
      objectMethod={route.concepts?.filter(item => ["技术对象", "核心部件", "技术手段", "具体结构"].includes(item.role)).map(item => item.term).join(" ").slice(0, 400) || undefined}
      selected={route.ipcCodes} disabled={controlsDisabled}
      onToggle={(code, included) => editTerms(() => included ? removeReportTerm(route, "ipc", code) : addReportIpc(route, code))} />}
    <ReportFeatureFormulaEditor formula={formula} keywordLimit={keywordLimit} label={displayId} disabled={disabled || !!removal}
      toolbar={<>
      <label className="flex flex-wrap items-center gap-3 text-sm font-medium">
        <span>检索式</span>
        <select aria-label={`${displayId} 检索方式`} value={searchMode} disabled={controlsDisabled}
          className="h-9 rounded-md border bg-background px-3"
          onChange={event => {
            const mode = event.target.value;
            editTerms(() => setReportSearchMode(route, mode === "ipc" ? "ipc" : mode === "keywords_ipc" ? "keywords_ipc" : "keywords"));
          }}>
          <option value="keywords">关键词检索</option>
          <option value="keywords_ipc" disabled={!route.ipcCodes.length}>关键词＋IPC 检索</option>
          <option value="ipc" disabled={!route.ipcCodes.length}>仅 IPC</option>
        </select>
      </label>
      <Button type="button" variant="ghost" className="ml-auto text-primary" size="sm" disabled={!formula || formulaEditing} onClick={async () => {
        try { await navigator.clipboard.writeText(formula); setMessage({ tone: "success", text: "已复制该特征检索式" }); }
        catch { setMessage({ tone: "error", text: "复制失败，可在文本框中手动复制" }); }
      }}>复制检索式</Button>
      </>}
      onStart={() => { closeExpansion(); setMessage(null); backup.current = route; setFormulaEditing(true); changeTerms({ ...route, formulaMode: "manual", formula: "", queryStatus: "pending_validation" }); }}
      onSave={value => { changeTerms(applyReportFormula(route, value)); expansionCache.current.clear(); setFormulaEditing(false); }}
      onCancel={() => { onRoute(backup.current); setFormulaEditing(false); }} />
    {message && <AlertMessage tone={message.tone}>{message.text}</AlertMessage>}
    </>}
  </section>;
  if (view !== "query") return editor;
  return <div className="relative min-w-0">
      {route.purpose !== "TOPIC" && <Dialog>
        <DialogTrigger asChild><Button type="button" variant="ghost" size="sm" className="absolute right-9 top-2.5 z-10 text-primary max-[360px]:right-7 max-sm:px-1 max-sm:text-xs sm:right-12"><FileText className="max-sm:hidden" />查看方案原文</Button></DialogTrigger>
        <DialogContent className="max-h-[85dvh] sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>方案原文</DialogTitle>
            <DialogDescription>{displayId} · {feature.text}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[55dvh] overflow-y-auto whitespace-pre-wrap text-sm leading-7 [overflow-wrap:anywhere]">
            {sourceText || citations.map(item => item.quote).join("\n\n") || "这条历史记录未保存方案原文。"}
          </div>
        </DialogContent>
      </Dialog>}
    <details id={`feature-query-${route.id}`} open className="group/query min-w-0 scroll-mt-24 rounded-xl border bg-card">
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded-xl p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[360px]:px-2 sm:gap-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 space-y-2">
          <span className="block text-sm font-medium text-muted-foreground">
            {route.purpose === "TOPIC" ? "原始关键词" : <span className="block pr-20 sm:pr-32">{displayId} <span className="whitespace-nowrap">技术特征</span></span>}
          </span>
          <span className="block text-sm font-medium leading-relaxed [overflow-wrap:anywhere]">{feature.text || "待补充技术特征"}</span>
          {route.formula && <span className="block truncate font-mono text-sm text-muted-foreground group-open/query:hidden">{route.formula}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 group-open/query:rotate-180" />
      </summary>
      <div className="space-y-2 px-4 pb-5 max-[360px]:px-2 sm:px-5">
        {children}
        {editor}
      </div>
    </details>
  </div>;
}

export function ReportFeatureSearchEditor({ plan, sourceText, onChange, onRetryKeywords, disabled = false, stage = "both" }: { plan: RetrievalPlan; sourceText?: string; onChange: (plan: RetrievalPlan) => void; onRetryKeywords?: (featureId: string) => void; disabled?: boolean; stage?: "features" | "queries" | "both" }) {
  const [deletions, setDeletions] = useState<Array<{ before: RetrievalPlan; after: RetrievalPlan; label: string }>>([]);
  const ipcLookup = useIpcMeanings(stage === "features" ? [] : plan.routes
    .flatMap(route => route.ipcCodes));
  const tree = buildFeatureTree(plan);
  const displayText = (text: string) => formatFeatureReferences(text, tree.displayIds);
  const displayIdFor = (id: string) => tree.displayIds.get(id) || "未定位特征";
  const warnings = [...new Set(featureWarnings(plan.warnings))].filter(warning =>
    !warning.includes("未取得") || plan.routes.some(route => warning.startsWith(`${route.featureId}：`) && !route.keywords.length));
  const unmappedUnits = plan.targetStructure?.technicalUnitReview?.units.filter(unit => !unit.featureIds.length) ?? [];
  const renderFeature = ({ feature, structured, route: existingRoute, displayId }: ReturnType<typeof buildFeatureTree>["unassigned"][number], child = false) => {
    const route = existingRoute || { id: `feature-${feature.id}`, featureId: feature.id, purpose: "SEMANTIC" as const, label: feature.id, keywords: [], ipcCodes: [], keywordMatch: "any" as const, formula: "" };
      return <details key={feature.id} className="group/feature min-w-0 rounded-xl open:bg-muted/20" open={!feature.text.trim()}>
        <summary className="flex min-h-14 cursor-pointer list-none items-start gap-3 rounded-xl p-3 text-start transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none sm:gap-4 sm:p-4 [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={child ? "font-mono text-xs font-medium tabular-nums text-muted-foreground" : "rounded-md bg-primary/10 px-2 py-1 font-mono text-xs font-semibold tabular-nums text-primary"}>{displayId}</span>
              {!child && structured?.hierarchyLevel === "L1" && <span className="text-xs text-muted-foreground">技术特征</span>}
              {structured?.sourceStatus !== "LOCATED" && <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400"><span className="size-1 rounded-full bg-current" />依据待核对</span>}
            </div>
            <p className={child ? "break-words text-sm leading-relaxed text-foreground sm:text-base" : "break-words text-base font-semibold leading-relaxed text-foreground sm:text-lg"}>{feature.text || "填写技术特征"}</p>
          </div>
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-border/70 bg-background text-muted-foreground group-open/feature:bg-primary/10 group-open/feature:text-primary"><ChevronDown aria-hidden="true" className="size-4 group-open/feature:rotate-180" /><span className="sr-only">展开或收起原文依据与编辑</span></span>
        </summary>
        <div className="mx-3 border-t border-border/60 py-4 sm:mx-4"><FeatureQuery key={route.id} view="feature" route={route} feature={feature} displayId={displayId} structured={structured} units={plan.targetStructure?.technicalUnitReview?.units.filter(unit => unit.featureIds.includes(feature.id))} disabled={disabled} ipcLookup={ipcLookup}
        onRoute={next => onChange({ ...plan, routes: plan.routes.map(item => item.id === route.id ? next : item) })}
        onDelete={plan.targetStructure && plan.features.length > 1 ? () => {
          const structure = plan.targetStructure!;
          const updated = { ...plan, schemeReview: undefined, structureReviewRequired: true, features: plan.features.filter(item => item.id !== feature.id), routes: plan.routes.filter(item => item.featureId !== feature.id), targetStructure: {
            ...structure, technicalUnitReview: undefined, features: structure.features.filter(item => item.id !== feature.id).map(item => item.parentFeatureId === feature.id ? { ...item, parentFeatureId: undefined, hierarchyLevel: "UNKNOWN" as const } : item), memberships: structure.memberships.filter(item => item.featureId !== feature.id),
            relations: structure.relations.filter(item => item.fromId !== feature.id && item.toId !== feature.id),
            alternatives: structure.alternatives.map(item => ({ ...item, featureIds: item.featureIds.filter(id => id !== feature.id) })).filter(item => item.featureIds.length >= 2), targets: [],
          } };
          setDeletions(previous => [
            ...(previous.length && JSON.stringify(previous[previous.length - 1].after) === JSON.stringify(plan) ? previous : []),
            { before: plan, after: updated, label: displayId },
          ]);
          onChange(updated);
        } : undefined}
        onText={text => onChange({ ...plan, schemeReview: undefined, targetStructure: plan.targetStructure ? {
          ...plan.targetStructure, technicalUnitReview: undefined,
          features: plan.targetStructure.features.map(item => item.id === feature.id ? { ...item, text, reviewStatus: "MODIFIED" as const, featureKinds: undefined, importanceCandidate: undefined, technicalDetails: undefined, featureLevel: undefined, parameters: undefined, uncertainties: undefined } : item),
          relations: plan.targetStructure.relations.filter(item => item.fromId !== feature.id && item.toId !== feature.id),
          sourceBlocks: plan.targetStructure.sourceBlocks?.map(item => item.id === `USER-${feature.id}` ? { ...item, text } : item),
          schemeGroups: plan.targetStructure.schemeGroups.map(group => ({ ...group, reviewStatus: "UNCERTAIN" as const })),
          targets: [],
        } : undefined, structureReviewRequired: true, warnings: [...(plan.warnings || []).filter(item => !item.startsWith("特征已修改")), "特征已修改，其技术关系、关键词和检索式已清除；请重新核对来源和检索条件。"].slice(-20), routes: plan.routes.map(item => item.featureId === feature.id ? { ...item, keywords: [], keywordStatus: "needs_confirmation", formula: "", semanticQuery: text } : item), features: plan.features.map(item => item.id === feature.id ? { ...item, text } : item) })} /></div></details>;
  };
  return <div className="space-y-4">
    {warnings.length ? <AlertMessage tone="warning"><details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden"><span className="flex-1">{warnings.length} 项内容待核对</span><ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" /></summary>
      <div className="mt-3 space-y-2 border-t border-amber-200/70 pt-3 leading-relaxed">{warnings.map((warning, index) => <p key={index}>{displayText(warning)}</p>)}</div>
    </details></AlertMessage> : null}
    {stage !== "queries" && <>
    {deletions.length > 0 && JSON.stringify(deletions[deletions.length - 1].after) === JSON.stringify(plan) && <AlertMessage tone="success"><div className="flex flex-wrap items-center gap-3">
      <span>已删除 {deletions[deletions.length - 1].label}</span>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => {
        const last = deletions[deletions.length - 1];
        onChange(last.before);
        setDeletions(previous => previous.slice(0, -1));
      }}>恢复删除的特征</Button>
    </div></AlertMessage>}
    <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
      <div className="flex items-center gap-3"><span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><GitBranch aria-hidden="true" className="size-5" /></span><div><h3 className="text-lg font-semibold tracking-tight">技术特征</h3><p className="mt-1 text-xs leading-relaxed text-muted-foreground">展开查看原文依据</p></div></div>
      <div className="flex flex-wrap items-center gap-2 text-xs"><span className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-muted-foreground"><Layers3 aria-hidden="true" className="size-3.5" />技术特征 <b className="font-semibold tabular-nums text-foreground">{tree.roots.length}</b></span>{tree.roots.some(root => root.children.length > 0) && <span className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-muted-foreground"><FileText aria-hidden="true" className="size-3.5" />历史二级实现 <b className="font-semibold tabular-nums text-foreground">{tree.roots.reduce((count, root) => count + root.children.length, 0)}</b></span>}</div>
    </div>
    {plan.schemeReview && <div className="space-y-1 text-sm text-muted-foreground">
      {plan.schemeReview.scopes.length > 0 && <p>{plan.schemeReview.scopes.length} 个可比对方案 · {plan.schemeReview.scopes.map(scope => scope.label).join("、")}</p>}
      {plan.schemeReview.pendingParts.length > 0 && <AlertMessage tone="warning"><details>
        <summary className="cursor-pointer">方案归属待核对（{plan.schemeReview.pendingParts.length}）</summary>
        <ul className="mt-2 space-y-1 pl-4">{plan.schemeReview.pendingParts.map(part => <li key={part.id}>{part.reason}</li>)}</ul>
      </details></AlertMessage>}
    </div>}
    {unmappedUnits.length > 0 && <AlertMessage tone="warning">
      <details>
        <summary className="cursor-pointer">{unmappedUnits.length} 个技术单元尚未关联技术特征</summary>
        <ul className="mt-2 space-y-1">{unmappedUnits.map(unit => <li key={unit.id}>{unit.id}：{unit.text}</li>)}</ul>
      </details>
    </AlertMessage>}
    <section aria-label="技术特征树" className="space-y-4">
      <ol className="space-y-4">
        {tree.roots.map(root => <li key={root.feature.id} className="min-w-0 rounded-2xl border border-border/80 bg-card p-2 shadow-sm sm:p-3">
          {renderFeature(root)}
          {!!root.children.length && <ol className="ms-4 mb-2 mt-1 space-y-1 border-s border-primary/20 ps-3 sm:ms-6 sm:ps-5">{root.children.map(child => <li className="relative before:absolute before:-start-3 before:top-7 before:h-px before:w-3 before:bg-primary/20 sm:before:-start-5 sm:before:w-5" key={child.feature.id}>{renderFeature(child, true)}</li>)}</ol>}
        </li>)}
      </ol>
      {tree.unassigned.filter(item => item.structured?.sourceStatus === "USER_SUPPLIED").map(item => <div key={item.feature.id} className="rounded-2xl border bg-card p-3">{renderFeature(item)}</div>)}
    </section>
    {plan.targetStructure && <Button type="button" variant="outline" disabled={disabled} onClick={() => {
      const structure = plan.targetStructure!;
      let index = plan.features.length + 1;
      while (plan.features.some(feature => feature.id === `F${index}`) || structure.sourceIds.includes(`USER-F${index}`)) index++;
      const id = `F${index}`, sourceId = `USER-${id}`;
      onChange({ ...plan, schemeReview: undefined, structureReviewRequired: true,
        features: [...plan.features, { id, text: "", importance: "KEY", isInnovation: false, synonyms: [] }],
        routes: [...plan.routes, { id: `feature-${id}`, featureId: id, purpose: "SEMANTIC", label: `${id} 技术特征检索`, keywords: [], keywordStatus: "needs_confirmation", keywordMatch: "any", ipcCodes: [], semanticQuery: "", formula: "" }],
        targetStructure: { ...structure, technicalUnitReview: undefined, sourceIds: [...structure.sourceIds, sourceId], sourceBlocks: [...(structure.sourceBlocks || []), { id: sourceId, text: "", locator: "用户填写的技术特征" }], features: [...structure.features, { id, text: "", type: "UNDETERMINED", sourceIds: [sourceId], citations: [], sourceStatus: "USER_SUPPLIED", hierarchyLevel: "L1", reviewStatus: "PENDING", attributionStatus: "UNRESOLVED" }], targets: [] },
      });
    }}>补充技术特征</Button>}
    </>}
    {stage !== "features" && <>
    <h3 className="sr-only">关键词、IPC 与检索式</h3>
    {plan.routes.length > 3 && <nav aria-label="定位技术特征检索式" className="flex flex-wrap gap-2">
      {plan.routes.filter(route => plan.features.some(feature => feature.id === route.featureId)).map(route => <a key={route.id} href={`#feature-query-${route.id}`} title={plan.features.find(feature => feature.id === route.featureId)?.text} onClick={() => {
        const card = document.getElementById(`feature-query-${route.id}`);
        if (card instanceof HTMLDetailsElement) card.open = true;
      }} className="inline-flex min-h-9 items-center rounded-md border bg-background px-3 py-1 text-sm font-medium text-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{displayIdFor(route.featureId || "")}</a>)}
    </nav>}
    {plan.routes.map(route => {
      const feature = plan.features.find(item => item.id === route.featureId);
      if (!feature) return null;
      const displayId = route.purpose === "TOPIC" ? "第 1 组" : displayIdFor(feature.id);
      const children = tree.roots.find(root => root.feature.id === feature.id)?.children.filter(item => !item.route) || [];
      return <FeatureQuery key={route.id} view="query" sourceText={sourceText} structured={plan.targetStructure?.features.find(item => item.id === feature.id)}
            units={plan.targetStructure?.technicalUnitReview?.units.filter(unit => unit.featureIds.includes(feature.id))} route={route} feature={feature} displayId={displayId} disabled={disabled} ipcLookup={ipcLookup} onText={() => {}} onRoute={next => onChange({ ...plan, routes: plan.routes.map(item => item.id === route.id ? next : item) })}>
          {!!children.length && <ul className="space-y-2 border-l pl-3 text-sm leading-6">
            {children.map(item => <li key={item.feature.id}><span className="mr-2 font-mono text-xs text-muted-foreground">{item.displayId}</span>{item.feature.text}</li>)}
          </ul>}
          {onRetryKeywords && route.keywordStatus === "needs_confirmation" && route.formulaMode !== "manual" && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onRetryKeywords(feature.id)}>重新提取 {displayId} 关键词</Button>}
      </FeatureQuery>;
    })}
    {tree.unassigned.filter(item => !item.route).map(item => (
      <p key={item.feature.id} className="border-l-2 pl-3 text-sm leading-6"><span className="mr-2 text-muted-foreground">{item.displayId}</span>{item.feature.text}</p>
    ))}
    {!isFeatureSearchReady(plan) && !plan.routes.some(route => route.formulaMode === "manual" && !route.formula) && (
      <AlertMessage tone="warning">请核对技术特征、检索式及所选模式需要的关键词或 IPC 分类号。</AlertMessage>
    )}
    </>}
  </div>;
}
