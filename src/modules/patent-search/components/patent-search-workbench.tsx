"use client";

import { AlertMessage } from "@/shared/ui/alert";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Loader2,
  Search,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { PatentText } from "@/modules/patents/components/patent-text";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { PatentFilterDialog } from "@/modules/patent-search/components/patent-search-filters";
import { IpcCodeBadge, IpcCodeEditor, useIpcMeanings } from "./ipc-code-editor";
import { IpcRecommendations } from "./ipc-recommendations";
import { FormulaFieldDialog } from "./keyword-field-dialog";
import { simplifyPatentFormula } from "../domain/formula-simplifier";
import { FormulaSimplificationPreview } from "./formula-simplification-preview";
import { patentDisplayTextLength } from "@/modules/patents/domain/patent-display-text";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import {
  formatKeywordExpression,
  hasKeywordOperators,
  keywordFieldFormula,
  parseKeywordExpression,
} from "@/modules/patent-search/domain/keyword-expression";
import { featureExploration, positiveText, sharedSearch } from "../domain/search-units";
import { initialExploration } from "../contracts/exploration";
import { takeIncomingFormula } from "../client/formula-handoff";
import { PassageEvidence, ResultSourceFilter } from "@/modules/report/components/result-source-filter";
import { explorationSources, filterResultSources, filteredFormula, strategyResultSources, type ResultFilter } from "@/modules/report/domain/result-sources";
import { rememberPatentSearchLocation } from "@/modules/patent-search/client/navigation";
import type { PatentSearchResponse } from "@/modules/patent-search/contracts/search";
import type { PatentSearchSnapshot } from "@/modules/patent-search/client/result-history";
import {
  patentSearchStrategySchema,
  type SearchStrategy,
} from "@/modules/patent-search/contracts/agent";

type Patent = {
  id: string;
  title: string;
  docNumber?: string;
  country?: string;
  kind?: string;
  applicant?: string;
  appDate?: string;
  abstract?: string;
  ipcCodes?: string[];
  matchSources?: Array<"keyword" | "semantic">;
  retrievalRouteIds?: string[];
};

const emptyStrategy: SearchStrategy = {
  topic: "",
  keywords: [],
  excludedKeywords: [],
  keywordMatch: "any",
  ipcCodes: [],
  sortBy: "pub_date_desc",
  limit: 10,
  searchScope: "all",
  explanation: "",
};
const splitTerms = (text: string) =>
  text
    .split(/[、,，;；\n\r]+/)
    .map((word) => word.trim())
    .filter(Boolean);
const kindLabels: Record<string, string> = {
  A: "发明专利",
  B: "发明专利",
  U: "实用新型",
  S: "外观设计",
};
const controlClass =
  "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50";
// 工作区只渲染一个检索工作台，筛选控件共用此固定前缀。
const conditionsId = "patent-search-conditions";

async function readPage(
  strategy: Partial<SearchStrategy>,
  cursor?: string,
  signal?: AbortSignal,
  semanticOnly = false,
  round?: { roundId: string; routes?: string[]; layer?: ResultFilter["layer"] },
): Promise<PatentSearchResponse> {
  const response = await fetch("/api/agent/patent-search/page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ strategy, cursor, semanticOnly: semanticOnly || undefined, ...round }),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "结果加载失败");
  return data;
}

export function PatentSearchWorkbench({
  conversationId,
  approvalStrategy,
  snapshot,
  initialPage = 1,
  results,
  errorMessage,
  busy,
  activity,
  onGroupingChange,
  restoring,
  loadError,
  onGenerate,
  onApply,
  onExplore,
  onRetry,
}: {
  conversationId: string | null;
  approvalStrategy?: SearchStrategy;
  snapshot: PatentSearchSnapshot | null;
  initialPage?: number;
  results: Patent[];
  errorMessage?: string;
  busy: boolean;
  activity: "generating" | "grouping" | "searching" | null;
  onGroupingChange: (grouping: boolean) => void;
  restoring: boolean;
  loadError: boolean;
  onGenerate: (request: string) => Promise<void>;
  onExplore?: (strategy: SearchStrategy) => void;
  onApply: (strategy: SearchStrategy) => Promise<void>;
  onRetry: () => void;
}) {
  const [request, setRequest] = useState("");
  const [draft, setDraft] = useState<SearchStrategy>(emptyStrategy);
  const [formulaMode, setFormulaMode] = useState(false);
  const [formulaText, setFormulaText] = useState("");
  const [keywordText, setKeywordText] = useState("");
  const [keywordsEdited, setKeywordsEdited] = useState(false);
  const [ipcText, setIpcText] = useState("");
  const [preferIpc, setPreferIpc] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [loadedPages, setLoadedPages] = useState<PatentSearchResponse[]>([]);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState("");
  const [sourceView, setSourceView] = useState<{ snapshot: PatentSearchSnapshot; filter: ResultFilter } | null>(null);
  const grouping = activity === "grouping";
  const [conditionsCollapsed, setConditionsCollapsed] = useState(
    Boolean(snapshot && !approvalStrategy),
  );
  const generation = useRef(0);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const round = snapshot;
  const sourceFilter = sourceView?.snapshot === round ? sourceView.filter : undefined;
  const strategy = round?.result.strategy;
  const exploration = round?.result.exploration;
  const sources = useMemo(() => exploration && strategy ? explorationSources(sharedSearch({ ...emptyStrategy, ...strategy }), ["ready", "empty"].includes(exploration.status))
    : strategy ? strategyResultSources(strategy, Boolean(round?.result.retrieval?.vector.count ||
    round?.result.items.some(item => item.matchSources?.includes("semantic")))) : [], [round, strategy, exploration]);
  const narrowed = sourceFilter?.routeId || sourceFilter?.method || sourceFilter?.featureId;
  const savedPage = useMemo(() => exploration && conversationId ? { roundId: conversationId,
    layer: sourceFilter?.layer,
    routes: narrowed ? filterResultSources(sources, sourceFilter ?? {}).map(item => item.id) : undefined } : undefined,
    [exploration, conversationId, sourceFilter, narrowed, sources]);
  const scope = !exploration && strategy?.formula ? filteredFormula(strategy.formula, sources, sourceFilter ?? {}) : undefined;
  const semanticOnly = sourceFilter?.routeId === "manual:semantic" || sourceFilter?.method === "semantic";
  const scopedStrategy = useMemo(() => !exploration && strategy && scope !== strategy.formula
    ? { ...strategy, formula: scope, formulaLabels: undefined } : strategy, [exploration, strategy, scope]);
  const savedStrategy = approvalStrategy || round?.result.strategy;
  const formConversation = useRef(conversationId);
  useEffect(() => {
    if (approvalStrategy) setConditionsCollapsed(false);
    else if (snapshot) setConditionsCollapsed(true);
  }, [snapshot, approvalStrategy]);
  useEffect(() => {
    if (conversationId || savedStrategy || restoring) return;
    let labels: SearchStrategy["formulaLabels"], solution = "";
    const incoming = takeIncomingFormula(value => { labels = value; }, text => { solution = text; });
    if (incoming && solution && onExplore) {
      onExplore({ ...emptyStrategy, sortBy: "relevance", formula: incoming, formulaLabels: labels, exploration: featureExploration(labels, solution) });
      return;
    }
    if (labels) setDraft(current => ({ ...current, formulaLabels: labels }));
    if (incoming) {
      setFormulaText(incoming);
      setFormulaMode(true);
    }
  }, [conversationId, savedStrategy, restoring, onExplore]);
  // 以策略来源切换为边界初始化表单，输入末尾分隔符不会被数组格式化吞掉。
  useEffect(() => {
    const switchedConversation = formConversation.current !== conversationId;
    formConversation.current = conversationId;
    // 确认流失败或结束时不能把用户刚提交的条件清空，仍可直接重试。
    if (!savedStrategy && !switchedConversation) return;
    const next = { ...emptyStrategy, ...savedStrategy };
    setDraft(next);
    setFormulaMode(Boolean(next.formula));
    setFormulaText(next.formula || "");
    setKeywordText(formatKeywordExpression(next));
    setKeywordsEdited(false);
    setIpcText(next.exploration?.ipc || next.ipcCodes.join("、"));
    setPreferIpc(next.exploration?.ipcPolicy === "prefer");
    setError("");
  }, [savedStrategy, conversationId]);
  useEffect(() => {
    const version = ++generation.current;
    const controller = new AbortController();
    setPage(1);
    setLoadedPages([]);
    setExpanded(new Set());
    setPageError("");
    if (!snapshot || !scopedStrategy) {
      setPaging(false);
      return;
    }
    setPaging(true);
    void (async () => {
      const pages: PatentSearchResponse[] = [];
      let next = snapshot.result.paginatedAll && (exploration ? !narrowed && !sourceFilter?.layer : !semanticOnly && scope === snapshot.result.strategy?.formula)
        ? (snapshot.result as PatentSearchResponse)
        : await readPage(
            scopedStrategy,
            undefined,
            controller.signal,
            semanticOnly, savedPage,
          );
      pages.push(next);
      while (pages.length < (sourceFilter ? 1 : initialPage) && next.nextCursor) {
        next = await readPage(
          scopedStrategy,
          next.nextCursor,
          controller.signal,
          semanticOnly, savedPage,
        );
        pages.push(next);
      }
      if (version === generation.current) {
        setLoadedPages(pages);
        setPage(pages.length);
      }
    })()
      .catch((error) => {
        if (!controller.signal.aborted)
          setPageError(error instanceof Error ? error.message : "结果加载失败");
      })
      .finally(() => {
        if (version === generation.current) setPaging(false);
      });
    return () => controller.abort();
  }, [snapshot, results, initialPage, sourceFilter, scopedStrategy, exploration, narrowed, semanticOnly, scope, savedPage]);
  useEffect(() => {
    setRequest("");
  }, [conversationId]);

  const disabled = busy || restoring || loadError || grouping;
  const explicitKeywordLogic = !formulaMode && hasKeywordOperators(keywordText);
  let expressionKeywords: string[] = [];
  let expressionError = "";
  if (explicitKeywordLogic) {
    try {
      expressionKeywords = parseKeywordExpression(keywordText).keywords;
    } catch (error) {
      expressionError =
        error instanceof Error ? error.message : "关键词表达式无效";
    }
  }
  const selectedKeywords = formulaMode
    ? []
    : explicitKeywordLogic
      ? expressionKeywords
      : splitTerms(keywordText);
  const simplified = formulaMode ? simplifyPatentFormula(formulaText.trim()) : undefined;
  const effectiveDraft = {
    ...draft,
    docNumber: draft.docNumber?.trim() || undefined,
    applicant: draft.applicant?.trim() || undefined,
    kind:
      draft.kind === "A" || draft.kind === "B"
        ? ("I" as const)
        : draft.kind === "S"
          ? undefined
          : draft.kind,
    keywordMatch: "all" as const,
    formula: simplified,
    exploration: undefined,
    formulaLabels: formulaMode ? draft.formulaLabels : undefined,
    keywordGroups: formulaMode || explicitKeywordLogic
      ? undefined
      : normalizeKeywordGroups(selectedKeywords, draft.keywordGroups),
    searchScope: "all" as const,
    sortBy: draft.sortBy,
    limit: 10,
    topic:
      (formulaMode && formulaText.trim().slice(0, 300)) ||
      (!draft.formula && draft.topic) ||
      request.trim().slice(0, 300) ||
      selectedKeywords.join("、").slice(0, 300) ||
      draft.docNumber?.trim() ||
      draft.applicant?.trim().slice(0, 300) ||
      "专利筛选",
    keywords: selectedKeywords,
    keywordExpression: explicitKeywordLogic ? keywordText.trim() : undefined,
    // AI 旧式结构已在关键词框中展示为 NOT，不能在用户编辑后保留隐藏排除条件。
    excludedKeywords: [],
    ipcCodes: formulaMode ? [] : splitTerms(ipcText),
  };
  let fieldFormula = formulaText;
  if (!formulaMode) {
    try { fieldFormula = keywordFieldFormula(effectiveDraft); }
    catch { fieldFormula = ""; }
  }
  const applied = { ...emptyStrategy, ...round?.result.strategy };
  const showIpc = !formulaMode || !!draft.exploration?.ipc;
  const hasText = formulaMode ? !!(positiveText(simplified || "") || draft.formulaLabels?.connector) : !!selectedKeywords.length;
  const canPrefer = hasText && !effectiveDraft.docNumber;
  const changed =
    preferIpc !== (applied.exploration?.ipcPolicy === "prefer") ||
    (showIpc && ipcText !== (applied.exploration?.ipc || applied.ipcCodes.join("、"))) ||
    formulaMode !== Boolean(applied.formula) ||
    (formulaMode
      ? simplified !== applied.formula
      : keywordText !== formatKeywordExpression(applied)) ||
    (
      [
        "docNumber",
        "applicant",
        "dateFrom",
        "dateTo",
        "appDateFrom",
        "appDateTo",
        "kind",
        "sortBy",
      ] as const
    ).some((field) => (draft[field] || "") !== (applied[field] || ""));
  const hasConditions = formulaMode
    ? Boolean(formulaText.trim())
    : Boolean(
        keywordText.trim() ||
        effectiveDraft.ipcCodes.length ||
        effectiveDraft.docNumber ||
        effectiveDraft.applicant ||
        draft.dateFrom || draft.dateTo || draft.appDateFrom || draft.appDateTo ||
        draft.kind
      );
  const apply = async () => {
    if (expressionError) {
      setError(expressionError);
      return;
    }
    const validation = patentSearchStrategySchema.safeParse(effectiveDraft);
    if (!validation.success) {
      setError(
        validation.error.issues.map((issue) => issue.message).join("；"),
      );
      return;
    }
    setError("");
    try {
      let strategy = validation.data;
      const originalTerms = (savedStrategy?.keywords || []).slice().sort();
      const currentTerms = strategy.keywords.slice().sort();
      // 已有分组且词表未改变时，尊重人工调整后的组；新增或删改词语时重新判断语义。
      if (
        !formulaMode &&
        strategy.keywords.length &&
        !strategy.keywordExpression &&
        (!savedStrategy?.keywordGroups ||
          JSON.stringify(originalTerms) !== JSON.stringify(currentTerms))
      ) {
        onGroupingChange(true);
        try {
          const response = await fetch("/api/agent/patent-search/keywords", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keywords: strategy.keywords }),
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "关键词分组失败");
          strategy = {
            ...strategy,
            keywordGroups: normalizeKeywordGroups(
              strategy.keywords,
              data.keywordGroups,
            ),
          };
        } finally {
          onGroupingChange(false);
        }
      }
      if (!formulaMode) setKeywordText(formatKeywordExpression(strategy));
      // 保留关键词编辑器的原始输入。仅在需要传递显式执行选项时转换为统一检索请求。
      setDraft({ ...strategy, exploration: formulaMode ? draft.exploration : undefined });
      const prefer = showIpc && canPrefer && preferIpc && !!ipcText.trim();
      if (!strategy.docNumber && (strategy.formula || strategy.keywords.length)
          && (prefer || strategy.formulaLabels || (formulaMode && draft.exploration))) {
        const labels = strategy.formulaLabels;
        const options = initialExploration();
        const codes = prefer || (formulaMode && showIpc) ? ipcText : "";
        strategy = patentSearchStrategySchema.parse(sharedSearch({ ...strategy, ipcCodes: prefer ? [] : strategy.ipcCodes, exploration: {
          ...options, mode: hasText ? "hybrid" : "formula",
          retainFeatures: labels ? labels.formula !== strategy.formula : undefined,
          ipc: codes, ipcPolicy: prefer ? "prefer" : "strict",
        } }));
      }
      await onApply(strategy);
    } catch (error) {
      setError(error instanceof Error ? error.message : "关键词分组失败");
    }
  };
  const generate = async (text = request) => {
    if (!text.trim() || disabled) return;
    setError("");
    await onGenerate(text.trim());
  };
  const activePage = loadedPages[page - 1];
  const effectiveResult = activePage || round?.result;
  const retrieval = effectiveResult?.retrieval;
  const total = activePage?.total ?? round?.result.total ?? results.length;
  const pages = Math.max(1, Math.ceil(total / 10));
  const currentPage = page;
  const shown = activePage?.items ?? [];
  const ipcLookup = useIpcMeanings([
    ...(formulaMode ? [] : splitTerms(ipcText)),
    ...shown.flatMap(patent => patent.ipcCodes || []),
  ]);
  const changePage = async (target: number) => {
    if (paging || target < 1) return;
    if (loadedPages[target - 1]) {
      setPage(target);
      return;
    }
    if (!activePage?.nextCursor || !scopedStrategy) return;
    const version = generation.current;
    setPaging(true);
    setPageError("");
    try {
      const next = await readPage(scopedStrategy, activePage.nextCursor, undefined, semanticOnly, savedPage);
      if (version !== generation.current) return;
      setLoadedPages((current) => [...current.slice(0, target - 1), next]);
      setPage(target);
      resultHeading.current?.scrollIntoView({
        block: "start",
        behavior: "smooth",
      });
    } catch (error) {
      if (version === generation.current)
        setPageError(error instanceof Error ? error.message : "结果加载失败");
    } finally {
      if (version === generation.current) setPaging(false);
    }
  };
  const sourceControls = {
    sources, snapshot: exploration, value: sourceFilter ?? {}, disabled: disabled || paging,
    onChange: (filter: ResultFilter) => {
      if (!round) return;
      setSourceView({ snapshot: round, filter });
      resultHeading.current?.focus({ preventScroll: true });
      resultHeading.current?.scrollIntoView({ block: "start" });
    },
  };
  const resetFilters = () => {
    setDraft((current) => ({
      ...current,
      excludedKeywords: [],
      docNumber: undefined,
      applicant: undefined,
      dateFrom: undefined,
      dateTo: undefined,
      appDateFrom: undefined,
      appDateTo: undefined,
      kind: undefined,
      sortBy: "pub_date_desc",
    }));
  };

  return (
    <div
      className="@container/search-workbench flex min-h-0 min-w-0 flex-1 flex-col"
      data-search-workbench
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar">
        <section
          aria-label="检索需求"
          className="mx-auto w-full max-w-[1016px] px-4 pt-8 sm:px-12"
        >
          <div className="mb-5 space-y-1.5">
            <h2 className="text-2xl leading-snug font-semibold tracking-tight sm:text-3xl">
              描述你要查找的专利
            </h2>
            <p className="text-sm leading-6 text-muted-foreground">
              AI 可帮你整理筛选条件。已有检索式时，可直接在下方使用。
            </p>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void generate();
            }}
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-input bg-card p-3 focus-within:ring-2 focus-within:ring-ring/30"
          >
            <label className="min-w-[min(100%,16rem)] flex-1">
              <span className="sr-only">描述专利检索需求</span>
              <input
                value={request}
                onChange={(event) => setRequest(event.target.value)}
                maxLength={20000}
                placeholder="描述技术需求，例如：改善动力电池散热均匀性的流道设计"
                disabled={disabled}
                className="min-h-11 w-full min-w-0 rounded-lg bg-transparent px-3 text-base placeholder:text-muted-foreground disabled:opacity-50"
              />
            </label>
            <Button
              type="submit"
              disabled={disabled || !request.trim()}
              className="min-h-11 gap-2 max-sm:w-full"
            >
              {activity === "generating" ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="size-4" aria-hidden="true" />
              )}
              {activity === "generating" ? "正在生成筛选条件" : "生成筛选条件"}
            </Button>
          </form>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted-foreground">试一试</span>
              {["固态电池", "电池散热", "充电控制"].map((text) => (
                <button
                  key={text}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setRequest(text);
                    void generate(text);
                  }}
                  className="min-h-8 rounded-md bg-muted px-2.5 hover:bg-accent disabled:opacity-50"
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        </section>

        <div className="mx-auto w-full max-w-[1016px] min-w-0 space-y-5 px-4 py-6 sm:px-12">
          <section
            aria-label="筛选条件"
            data-search-filter-panel
            className="min-w-0 px-1 py-5 sm:px-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-primary">
                <SlidersHorizontal className="size-4" aria-hidden="true" />
                筛选条件
              </h2>
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">
                  {approvalStrategy
                    ? "待确认"
                    : round && !changed
                      ? "已应用"
                      : "待应用"}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-expanded={!conditionsCollapsed}
                  aria-controls={conditionsId}
                  onClick={() => setConditionsCollapsed((current) => !current)}
                >
                  {conditionsCollapsed ? "展开条件" : "收起条件"}
                  {conditionsCollapsed ? (
                    <ChevronDown className="size-4" aria-hidden="true" />
                  ) : (
                    <ChevronUp className="size-4" aria-hidden="true" />
                  )}
                </Button>
              </div>
            </div>
              {savedStrategy?.warnings?.map((warning, index) => (
                <AlertMessage tone="warning" key={index} className="mt-3">{warning}</AlertMessage>
              ))}
            <div id={conditionsId} hidden={conditionsCollapsed}>
              {restoring ? (
                <AlertMessage loading className="mt-4">正在恢复筛选条件…</AlertMessage>
              ) : (
                <>
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <div role="group" aria-label="检索方式" className="inline-flex gap-1 rounded-lg bg-muted p-1">
                      {([false, true] as const).map((useFormula) => (
                        <Button
                          key={String(useFormula)}
                          type="button"
                          size="sm"
                          variant={formulaMode === useFormula ? "secondary" : "ghost"}
                          className={formulaMode === useFormula ? "bg-background shadow-sm" : "text-muted-foreground"}
                          aria-pressed={formulaMode === useFormula}
                          disabled={disabled}
                          onClick={() => {
                            setFormulaMode(useFormula);
                            setError("");
                          }}
                        >
                          {useFormula ? "检索式" : "关键词与 IPC"}
                        </Button>
                      ))}
                    </div>
                    <FormulaFieldDialog formula={fieldFormula} disabled={disabled}
                      hint={formulaMode ? undefined : "修改后将转为检索式，保留已有分组和 IPC，独立关键词用 AND 连接。"}
                      onChange={value => { setFormulaText(value); setFormulaMode(true); setError(""); }} />
                  </div>
                  {formulaMode ? (
                    <div className="mt-4 space-y-2">
                      <label className="grid gap-2 text-xs font-medium">
                        完整检索式
                        <textarea
                          aria-label="完整检索式"
                          aria-describedby="patent-search-formula-help"
                          rows={3}
                          disabled={disabled}
                          value={formulaText}
                          onChange={(event) => {
                            setFormulaText(event.target.value);
                            setError("");
                          }}
                          placeholder='例如：("电池" OR "储能装置") AND (H01M OR H02J) AND NOT "铅酸"'
                          className={`${controlClass} resize-y font-mono`}
                        />
                      </label>
                      {draft.formulaLabels?.connector && draft.formulaLabels.formula !== simplified && <p className="text-xs text-muted-foreground">
                        检索式已修改，语义检索仍使用原技术特征，限定条件以当前检索式为准。
                        <button type="button" disabled={disabled} className="ml-2 text-primary underline"
                          onClick={() => setDraft(current => ({ ...current, formulaLabels: undefined }))}>解除特征关联</button>
                      </p>}
                      <FormulaSimplificationPreview original={formulaText} simplified={simplified} />
                      <p id="patent-search-formula-help" className="text-xs text-muted-foreground">
                        普通词默认查全文。用 TIAB=电池 限定标题和摘要，用 IPC=H01M 指定分类号。支持括号、AND、OR、NOT，最多 2000 字。
                      </p>
                    </div>
                  ) : (
                    <>
                      <fieldset
                        disabled={disabled}
                        className="mt-4 grid min-w-0 grid-cols-1 items-start gap-4 @min-[48rem]/search-workbench:grid-cols-2"
                      >
                        <legend className="sr-only">编辑筛选条件</legend>
                        <label className="grid gap-2 text-xs font-medium">
                          关键词
                          <textarea
                            aria-label="检索关键词"
                            value={keywordText}
                            onChange={(event) => {
                              setKeywordText(event.target.value);
                              setKeywordsEdited(true);
                            }}
                            placeholder="例如：(新能源汽车 OR 电动汽车) AND 电池热管理 AND NOT 铅酸电池"
                            aria-describedby="patent-search-keyword-help"
                            rows={3}
                            className={`${controlClass} resize-y`}
                          />
                        </label>
                        <IpcCodeEditor value={ipcText} onChange={setIpcText} disabled={disabled} lookup={ipcLookup} />
                      </fieldset>
                      {keywordsEdited && !expressionError && selectedKeywords.length <= 15 && (
                        <IpcRecommendations keywords={selectedKeywords} featureText={draft.topic || undefined}
                          groups={effectiveDraft.keywordGroups?.map(group => group.keywords)} selected={splitTerms(ipcText)} disabled={disabled}
                          onAdd={code => setIpcText(current => [...splitTerms(current), code].join("、"))} />
                      )}
                      <p
                        id="patent-search-keyword-help"
                        className="mt-2 text-xs text-muted-foreground"
                      >
                        AND 同时满足，OR 满足任一，NOT
                        排除；可用括号分组，含空格的短语用英文双引号。未写运算符时由
                        AI 分组。
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        NOT 只匹配标题和摘要，避免因说明书背景中的提及而排除专利。
                      </p>
                    </>
                  )}
                  {formulaMode && showIpc && <div className="mt-3">
                    <IpcCodeEditor value={ipcText} onChange={setIpcText} disabled={disabled} lookup={ipcLookup} />
                  </div>}
                  {showIpc && ipcText.trim() && <label className="mt-4 flex items-center gap-2 text-xs">IPC 匹配方式
                      <select aria-label="IPC 匹配方式" disabled={disabled || !canPrefer} className="h-9 rounded-lg border bg-card px-2"
                        value={canPrefer && preferIpc ? "prefer" : "strict"} onChange={event => {
                          const prefer = event.target.value === "prefer";
                          setPreferIpc(prefer);
                          if (prefer) setDraft(current => ({ ...current, sortBy: "relevance" }));
                        }}>
                        <option value="strict">严格限定</option><option value="prefer">优先匹配</option>
                      </select>
                  </label>}
                  <div className="mt-4 flex justify-end border-t pt-3">
                    <PatentFilterDialog idPrefix={conditionsId} strategy={draft} disabled={disabled} basicOnly
                      onChange={filters => setDraft(current => ({ ...current, ...filters }))} />
                  </div>
                  <p className="mt-4 text-xs text-muted-foreground">
                    {draft.docNumber?.trim()
                      ? "按公开号精确匹配 · 其他筛选条件同时生效；关键词匹配标题和摘要 ·"
                      : formulaMode
                        ? "按检索式及其他筛选条件执行 ·"
                        : "检索范围：标题、摘要、说明书和权利要求 ·"}
                    {draft.sortBy === "relevance"
                      ? "按相关性排序"
                      : draft.sortBy === "pub_date_asc"
                        ? "按申请日从早到晚排序"
                        : "按申请日从新到旧排序"}{" "}
                    · 全部匹配专利分页展示
                  </p>
                  {error && (
                    <AlertMessage tone="error" className="mt-3">{error}</AlertMessage>
                  )}
                  <div className="mt-5 flex flex-wrap justify-end gap-3">
                    <Button
                      variant="outline"
                      disabled={disabled}
                      onClick={resetFilters}
                    >
                      清空筛选
                    </Button>
                    <Button
                      disabled={disabled || !hasConditions}
                      onClick={() => void apply()}
                      className="min-h-10 gap-2"
                    >
                      {activity === "searching" ? (
                        <Loader2
                          className="size-4 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <ArrowRight className="size-4" aria-hidden="true" />
                      )}
                      {grouping
                        ? "正在整理关键词分组"
                        : activity === "searching"
                          ? "正在检索"
                          : formulaMode
                            ? "应用检索式并检索"
                            : "应用筛选条件并检索"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </section>

          <section aria-label="专利检索结果" className="min-w-0 space-y-4">
            {restoring ? (
              <AlertMessage loading>正在恢复检索结果…</AlertMessage>
            ) : loadError ? (
              <AlertMessage tone="error">
                <p>
                  无法恢复该会话，请重试。
                </p>
                <Button variant="outline" onClick={onRetry}>
                  重新加载
                </Button>
              </AlertMessage>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2
                    ref={resultHeading} tabIndex={-1}
                    className="text-base font-semibold"
                    aria-live="polite"
                  >
                    专利检索结果
                    <span className="ms-2 text-sm font-normal text-muted-foreground">
                      {round || results.length
                        ? effectiveResult?.degradedSample
                          ? `已找到 ${total.toLocaleString()} 篇候选（不完整）`
                          : `匹配 ${total.toLocaleString()} 篇`
                        : "等待检索"}
                    </span>
                  </h2>
                  {round?.searchedAt && (
                    <time
                      dateTime={round.searchedAt}
                      className="text-xs text-muted-foreground"
                    >
                      {new Date(round.searchedAt).toLocaleString("zh-CN", {
                        hour12: false,
                      })}
                    </time>
                  )}
                </div>
                {round && (
                  <div className="space-y-2 text-xs text-muted-foreground">
                    {effectiveResult?.degraded && (
                      <AlertMessage tone="warning">
                        {effectiveResult.degradationNotice ||
                          "已降级为标题/摘要检索，未检索权利要求和说明书。"}
                      </AlertMessage>
                    )}
                    {retrieval?.warnings?.map((warning) => (
                      <AlertMessage key={warning} tone="warning">{warning}</AlertMessage>
                    ))}
                    {effectiveResult?.total !== undefined &&
                      !effectiveResult.degradedSample && (
                        <p>
                          {effectiveResult.totalIsExact === false
                            ? "候选范围匹配"
                            : "匹配总数"}
                          ：{effectiveResult.total.toLocaleString()} 篇
                        </p>
                      )}
                    <p className="break-words">
                      {applied.formula ||
                        formatKeywordExpression(applied) ||
                        (applied.docNumber ? `公开号：${formatPublicationNumber({ docNumber: applied.docNumber })}` : "已保存的检索")}
                      {applied.exploration?.ipc && <span> · IPC {applied.exploration.ipcPolicy === "prefer" ? "优先匹配" : "严格限定"} {applied.exploration.ipc}</span>}
                      {round.result.strategy?.ipcCodes?.length
                        ? ` · IPC：${round.result.strategy.ipcCodes.join("、")}`
                        : ""}
                    </p>
                  </div>
                )}
                {round && <ResultSourceFilter {...sourceControls} />}
                {busy && (
                  <AlertMessage loading>
                    {activity === "searching"
                      ? "正在执行检索，已有结果保留显示。"
                      : "正在整理筛选条件，已有结果保留显示。"}
                  </AlertMessage>
                )}
                {!busy && errorMessage && (
                  <AlertMessage tone="error">{errorMessage}</AlertMessage>
                )}
                <div
                  data-patent-results-grid
                  className="grid min-w-0 grid-cols-1 divide-y"
                >
                  {shown.map((patent) => {
                    const publicationNumber = formatPublicationNumber(patent);
                    const href = `/patents/${encodeURIComponent(patent.id)}?returnTo=patent-search${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}&searchPage=${currentPage}` : ""}`;
                    return (
                      <article
                        key={patent.id}
                        className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5"
                      >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                          <Link
                            href={href}
                            onNavigate={() =>
                              rememberPatentSearchLocation(
                                conversationId,
                                currentPage,
                              )
                            }
                            className="break-all font-medium text-primary"
                          >
                            {publicationNumber || "公开号未知"}
                          </Link>
                          {patent.kind && (
                            <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">
                              {kindLabels[patent.kind] || patent.kind}
                            </span>
                          )}
                          <span className="text-muted-foreground">
                            申请日：{patent.appDate || "日期未知"}
                          </span>
                        </div>
                        <h3 className="mt-3 break-words text-base font-semibold leading-7">
                          <Link
                            href={href}
                            onNavigate={() =>
                              rememberPatentSearchLocation(
                                conversationId,
                                currentPage,
                              )
                            }
                            className="hover:text-primary"
                          >
                            <PatentText>
                              {patent.title || "未命名专利"}
                            </PatentText>
                          </Link>
                        </h3>
                        <p className="mt-2 break-words text-xs text-muted-foreground">
                          申请人：{patent.applicant || "未知"}
                        </p>
                        <p className="mt-4 break-words text-sm leading-7 text-muted-foreground">
                          <PatentText
                            maxLength={
                              expanded.has(patent.id) ? undefined : 180
                            }
                          >
                            {patent.abstract || "暂无摘要"}
                          </PatentText>
                        </p>
                        <PassageEvidence passage={patent.passage} />
                        <div className="mt-4 flex flex-col gap-3">
                          <div className="flex min-w-0 flex-wrap gap-1.5">
                            {patent.ipcCodes?.map((ipc) => (
                              <IpcCodeBadge key={ipc} code={ipc} lookup={ipcLookup} />
                            ))}
                          </div>
                          <div
                            data-patent-card-actions
                            className="flex w-full flex-wrap items-center justify-end gap-3"
                          >
                            {patentDisplayTextLength(patent.abstract || "") >
                              180 && (
                              <button
                                type="button"
                                aria-expanded={expanded.has(patent.id)}
                                onClick={() =>
                                  setExpanded((current) => {
                                    const next = new Set(current);
                                    if (next.has(patent.id))
                                      next.delete(patent.id);
                                    else next.add(patent.id);
                                    return next;
                                  })
                                }
                                className="inline-flex min-h-9 items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                              >
                                {expanded.has(patent.id) ? (
                                  <>
                                    收起
                                    <ChevronUp className="size-3.5" />
                                  </>
                                ) : (
                                  <>
                                    展开摘要
                                    <ChevronDown className="size-3.5" />
                                  </>
                                )}
                              </button>
                            )}
                            <PatentQuickAnalysis
                              number={publicationNumber}
                              title={patent.title}
                            />
                            <Link
                              href={href}
                              onNavigate={() =>
                                rememberPatentSearchLocation(
                                  conversationId,
                                  currentPage,
                                )
                              }
                              className="inline-flex min-h-9 items-center gap-1 rounded px-1 text-xs font-medium text-primary hover:bg-primary/5"
                            >
                              查看详情
                              <ArrowUpRight
                                className="size-3.5"
                                aria-hidden="true"
                              />
                            </Link>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
                {pageError && (
                  <AlertMessage tone="error">
                    <p>{pageError}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (!loadedPages.length) onRetry();
                        else void changePage(page + 1);
                      }}
                    >
                      重试
                    </Button>
                  </AlertMessage>
                )}
                {paging && (
                  <AlertMessage loading>正在加载专利结果…</AlertMessage>
                )}
                {!paging && !pageError && !shown.length && (
                  <div className="rounded-xl border border-dashed border-border bg-card px-5 py-12 text-center">
                    <Search
                      className="mx-auto mb-4 size-7 text-primary/60"
                      aria-hidden="true"
                    />
                    <h3 className="font-medium">
                      {round ? "当前范围没有符合条件的专利" : formulaMode ? "检索式待确认" : "从技术需求开始检索"}
                    </h3>
                    <p className="mx-auto mt-2 max-w-md text-sm leading-7 text-muted-foreground">
                      {exploration?.layers?.expanded && !sourceFilter?.layer ? "可切换至扩展线索或全部结果。" : formulaMode
                        ? "核对检索式和筛选条件后，点击“应用检索式并检索”查看结果。"
                        : round
                          ? "可调整关键词、IPC 或筛选条件后重新应用。"
                          : "输入需求生成筛选条件，或直接填写关键词；确认应用后，结果会显示在这里。"}
                    </p>
                  </div>
                )}
                {!!shown.length && (
                  <nav
                    aria-label="本轮结果分页"
                    className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground"
                  >
                    <span>
                      显示 {(currentPage - 1) * 10 + 1}–
                      {(currentPage - 1) * 10 + shown.length} /{" "}
                      {total.toLocaleString()} 篇
                    </span>
                    <div className="flex items-center gap-3">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={paging || currentPage <= 1}
                        onClick={() => void changePage(currentPage - 1)}
                      >
                        上一页
                      </Button>
                      <span>
                        {currentPage} / {pages}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={paging || !activePage?.nextCursor}
                        onClick={() => void changePage(currentPage + 1)}
                      >
                        下一页
                      </Button>
                    </div>
                  </nav>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
