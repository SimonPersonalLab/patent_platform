"use client";
import { AlertMessage } from "@/shared/ui/alert";
import { isOperationAbort, useCancellableOperation } from "@/shared/hooks/use-cancellable-operation";


import { useEffect, useRef, useState } from "react";
import { ReportFeatureSearchEditor, isFeatureSearchReady } from "@/modules/report/components/report-feature-search-editor";
import { ReportFormulaPicker } from "@/modules/report/components/report-formula-picker";
import { ResultSourceFilter } from "@/modules/report/components/result-source-filter";
import type { ExplorationSnapshot } from "../contracts/exploration";
import { explorationSources, featureStrategy, featureResultSources, filteredFormula, filterResultSources, strategyPageSourceIds, strategyResultSources, type ResultFilter } from "@/modules/report/domain/result-sources";
import { openFormulaInWorkbench } from "../client/formula-handoff";
import { featurePlanFormula } from "@/modules/report/domain/report-keyword-formula";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { featureHistoryFields } from "@/modules/patent-search/domain/feature-history";
import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";
import { SearchTermsEditor } from "@/modules/patent-search/components/search-terms-editor";
import { buildIpcFormula, buildPatentSearchFormula } from "@/modules/patent-search/domain/formula-builder";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  FileText,
  Loader2,
  Search,
  Upload,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { WorkspaceHeader } from "@/modules/workspace/components/workspace-header";
import { Textarea } from "@/shared/ui/textarea";
import { DisclosureInputMethod } from "@/modules/disclosure/components/disclosure-input-method";
import { ApplyFormulaButton } from "./apply-formula-button";
import { FormulaProgress } from "./formula-progress";
import { FormulaOperatorEditor } from "./formula-operator-editor";
import { simplifyPatentFormula } from "../domain/formula-simplifier";
import { FormulaSimplificationPreview } from "./formula-simplification-preview";
import { cn } from "@/shared/utils";
import { PatentSearchResults } from "@/modules/patent-search/components/patent-search-results";
import type { PatentItem } from "@/modules/patents/domain/types";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";
import type { PatentSearchResult } from "@/modules/patent-search/contracts/search";

type Step = 1 | 2 | 3;
type IpcItem = { code: string; name: string };
type KeywordRelationGroup = { keywords: string[]; operator: "AND" | "OR" };
const SEARCH_PAGE_SIZE = 20;
const templates = [
  { id: "keywords-only", name: "关键词检索" },
  { id: "ipc-keywords", name: "关键词＋IPC 检索" },
  { id: "ipc-only", name: "仅 IPC" },
] as const;
type FormulaHistorySnapshot = {
  fileName: string;
  ipcList: IpcItem[];
  keywords: string[];
  keywordGroups?: KeywordRelationGroup[];
  selectedTemplate: (typeof templates)[number]["id"];
  formula: string | null;
  total: number;
  offset?: number;
  results: PatentItem[];
  confirmed: boolean;
  featureSearch?: FeatureSearchSnapshot;
  exploration?: ExplorationSnapshot;
  resultFilter?: ResultFilter;
  pageCursors?: Record<string, string>;
};

type FeatureContext = { disclosure: ParsedDisclosure; retrievalPlan: RetrievalPlan };
type FeatureSearchSnapshot = FeatureContext & { connector?: "OR" | "AND"; candidates?: PatentItem[]; warnings: string[]; resultFilter?: ResultFilter };

function buildFormula(
  template: (typeof templates)[number]["id"],
  keywords: string[],
  ipcList: IpcItem[],
  keywordGroups: KeywordRelationGroup[] = [],
) {
  if (template === "ipc-only") return buildIpcFormula(ipcList.map(item => item.code));
  return buildPatentSearchFormula(
    keywords,
    template === "ipc-keywords" ? ipcList.map((ipc) => ipc.code) : [],
    keywordGroups,
  );
}
function isFormulaHistorySnapshot(
  value: unknown,
): value is FormulaHistorySnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Record<string, unknown>;
  return (
    typeof snapshot.fileName === "string" &&
    Array.isArray(snapshot.ipcList) &&
    Array.isArray(snapshot.keywords) &&
    (snapshot.keywordGroups === undefined ||
      Array.isArray(snapshot.keywordGroups)) &&
    (typeof snapshot.formula === "string" || (snapshot.formula === null && !!snapshot.featureSearch)) &&
    typeof snapshot.total === "number" &&
    (snapshot.offset === undefined ||
      (typeof snapshot.offset === "number" && snapshot.offset >= 0)) &&
    Array.isArray(snapshot.results) &&
    (snapshot.selectedTemplate === "ipc-keywords" ||
      snapshot.selectedTemplate === "keywords-only" || snapshot.selectedTemplate === "ipc-only") &&
    typeof snapshot.confirmed === "boolean"
  );
}
export function SearchFormulaWorkflow({
  fileName: initialFileName,
  onBack,
  embedded = false,
  conversationId,
  onBusyChange,
  onSaved,
}: {
  fileName?: string;
  onBack?: () => void;
  embedded?: boolean;
  conversationId?: string | null;
  onBusyChange?: (busy: boolean) => void;
  onSaved?: (id: string) => void;
}) {
  const operation = useCancellableOperation();
  const readHistory = operation.request;
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedConversationId = embedded
    ? conversationId
    : searchParams.get("conversationId");
  const [savedConversationId, setSavedConversationId] = useState<string | null>(
    requestedConversationId || null,
  );
  const [step, setStep] = useState<Step>(1);
  const fileInput = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [inputMode, setInputMode] = useState<"file" | "text">("file");
  const [disclosureText, setDisclosureText] = useState("");
  const [featureContext, setFeatureContext] = useState<FeatureContext | null>(null);
  const [featureResult, setFeatureResult] = useState<FeatureSearchSnapshot | null>(null);
  const [exploration, setExploration] = useState<ExplorationSnapshot>();
  const [connector, setConnector] = useState<"OR" | "AND">("OR");
  const resultsTop = useRef<HTMLDivElement>(null);
  const [manualFilter, setManualFilter] = useState<ResultFilter>({});
  const resultFilter = featureResult ? featureResult.resultFilter ?? {} : manualFilter;
  const [pageCursors, setPageCursors] = useState<Record<string, string>>({});
  const [isPreparingQueries, setIsPreparingQueries] = useState(false);
  const [fileName, setFileName] = useState(initialFileName || "尚未上传交底书");
  const [isDisclosureParsed, setIsDisclosureParsed] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  // 带历史记录编号进入时，在首帧就覆盖默认的上传步骤，避免异步恢复前闪现步骤一。
  const [isRestoring, setIsRestoring] = useState(
    Boolean(requestedConversationId),
  );
  const [ipcList, setIpcList] = useState<IpcItem[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordGroups, setKeywordGroups] = useState<KeywordRelationGroup[]>(
    [],
  );
  const [selectedTemplate, setSelectedTemplate] =
    useState<(typeof templates)[number]["id"]>("ipc-keywords");
  const [formula, setFormula] = useState("");
  const simplified = simplifyPatentFormula(formula);
  const resultSources = featureResult ? featureResultSources(featureResult.retrievalPlan)
    : simplified ? strategyResultSources({ formula: simplified }) : [];
  const filterSources = exploration ? explorationSources(featureResult
    ? featureStrategy(featureResult.retrievalPlan, featureResult.connector, exploration.counts?.solution ? featureResult.disclosure.technicalSolution : undefined) : { formula: simplified },
    ["ready", "empty"].includes(exploration.status)) : resultSources;
  const [searchTermsChanged, setSearchTermsChanged] = useState(false);
  const [searchResults, setSearchResults] = useState<PatentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [searchOffset, setSearchOffset] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [isSavingPage, setIsSavingPage] = useState(false);
  const resultsBusy = isSearching || isSavingPage;
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    onBusyChange?.(isParsing || isPreparingQueries || resultsBusy || isRestoring);
    return () => onBusyChange?.(false);
  }, [isParsing, isPreparingQueries, resultsBusy, isRestoring, onBusyChange]);
  const readyForFormula = keywords.length > 0;

  const showError = (message: string) => {
    setError(message);
    window.setTimeout(() => setError(""), 5000);
  };
  const saveSearchHistory = async ({
    nextConfirmed = confirmed,
    results = searchResults,
    resultTotal = total,
    resultOffset = searchOffset,
    featureSearch = featureResult,
    filter = manualFilter,
    round = exploration,
    cursors = pageCursors,
  }: {
    nextConfirmed?: boolean;
    results?: PatentItem[];
    resultTotal?: number;
    resultOffset?: number;
    featureSearch?: FeatureSearchSnapshot | null;
    filter?: ResultFilter;
    round?: ExplorationSnapshot;
    cursors?: Record<string, string>;
  } = {}) => {
    const response = await operation.request("/api/patent/search-formula-history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: savedConversationId || undefined,
        fileName, exploration: round,
        ...(featureSearch ? featureHistoryFields(featureSearch.retrievalPlan, ipcList, featureSearch.connector)
          : { ipcList, keywords, keywordGroups, selectedTemplate, formula: simplified }),
        featureSearch: featureSearch || undefined,
        resultFilter: !featureSearch && (filter.routeId || filter.method || filter.layer) ? filter : undefined,
        pageCursors: cursors,
        total: resultTotal,
        offset: resultOffset,
        results,
        confirmed: nextConfirmed,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "保存检索记录失败");
    setSavedConversationId(data.id);
    onSaved?.(data.id);
    return data.id as string;
  };
  useEffect(() => {
    setSavedConversationId(requestedConversationId || null);
    if (!requestedConversationId) {
      setIsRestoring(false);
      return;
    }
    let active = true;
    setIsRestoring(true);
    const restoreFromSidebar = async () => {
      try {
        const response = await readHistory(
          `/api/agent/conversations/${encodeURIComponent(requestedConversationId)}`,
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "读取历史记录失败");
        if (
          data.conversation?.type !== "search_formula" ||
          !isFormulaHistorySnapshot(data.searchResults)
        )
          throw new Error("该检索式历史记录内容不可用");
        if (!active) return;
        const snapshot = data.searchResults;
        const fields = snapshot.featureSearch ? featureHistoryFields(snapshot.featureSearch.retrievalPlan, snapshot.ipcList, snapshot.featureSearch.connector) : snapshot;
        setFileName(snapshot.fileName);
        setIpcList(fields.ipcList);
        setKeywords(fields.keywords);
        setKeywordGroups(fields.keywordGroups || []);
        setSelectedTemplate(fields.selectedTemplate);
        setFormula(fields.formula ?? "");
        setFeatureContext(snapshot.featureSearch ? {
          disclosure: snapshot.featureSearch.disclosure, retrievalPlan: snapshot.featureSearch.retrievalPlan,
        } : null);
        setFeatureResult(snapshot.featureSearch || null);
        setExploration(snapshot.exploration);
        setConnector(snapshot.featureSearch?.connector ?? "OR");
        setManualFilter(snapshot.resultFilter ?? {});
        setPageCursors(snapshot.featureSearch?.candidates ? {} : snapshot.pageCursors || {});
        setTotal(snapshot.total);
        setSearchOffset(snapshot.offset || 0);
        setSearchResults(snapshot.results);
        setConfirmed(snapshot.confirmed);
        setSearchTermsChanged(false);
        setSavedConversationId(requestedConversationId);
        setIsDisclosureParsed(true);
        setStep(3);
      } catch (cause) {
        if (active)
          showError(
            cause instanceof Error ? cause.message : "读取历史记录失败",
          );
      } finally {
        if (active) setIsRestoring(false);
      }
    };
    void restoreFromSidebar();
    return () => {
      active = false;
    };
  }, [requestedConversationId, readHistory]);
  const parseDisclosure = async (file?: File) => {
    if (isParsing) return;
    if (inputMode === "text" && (disclosureText.trim().length < 20 || disclosureText.trim().length > 120000)) return showError("请输入 20 至 120000 字的技术方案文本。");
    if (inputMode === "file" && !file) return;
    setFileName(inputMode === "text" ? "文本技术方案" : file!.name);
    setIsDisclosureParsed(false);
    const runningOperation = operation.begin();
    setIsParsing(true);
    setError("");
    const form = new FormData();
    if (inputMode === "text") form.append("text", disclosureText.trim());
    else if (file) form.append("file", file);
    form.append("template", selectedTemplate);
    form.append("reportMode", "feature-semantic");
    form.append("featureOnly", "true");
    try {
      const response = await operation.request("/api/agent/patent-search-strategy", {
        method: "POST",
        headers: { "x-report-mode": "feature-semantic" },
        body: form,
      });
      const strategy = await response.json();
      if (!response.ok)
        throw new Error(strategy.error || "智能体生成检索策略失败");
      if (!strategy.retrievalPlan || !strategy.disclosure)
        throw new Error("未取得技术特征，请重新提取交底书");
      setFeatureContext({ disclosure: strategy.disclosure, retrievalPlan: strategy.retrievalPlan });
      setFeatureResult(null);
      setSelectedFile(null);
      setIpcList(
        strategy.strategy.ipcCodes.map((code: string) => ({
          code,
          name: "智能体推荐",
        })),
      );
      setKeywords(strategy.strategy.keywords);
      setKeywordGroups(strategy.strategy.keywordGroups);
      setFormula(strategy.generatedFormula || "");
      setSearchTermsChanged(false);
      setIsDisclosureParsed(true);
      if (/未完成|超时|失败|请检查后重试/.test(strategy.strategy.rationale || "")) setError(strategy.strategy.rationale);
    } catch (caught) {
      if (isOperationAbort(caught)) return;
      showError(caught instanceof Error ? caught.message : "交底书解析失败");
    } finally {
      operation.finish(runningOperation);
      setIsParsing(false);
    }
  };
  const chooseDisclosure = (file?: File) => {
    if (!file || isParsing) return;
    if (!/\.(docx?|pdf|txt)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
      setError("请选择非空的 DOC、DOCX、PDF 或 TXT 交底书，大小不超过 10 MB。");
      return;
    }
    setSelectedFile(file);
    setFeatureContext(null);
    setFeatureResult(null);
    setIsDisclosureParsed(false);
    setError("");
  };
  const updateFeaturePlan = (retrievalPlan: RetrievalPlan) => {
    setFeatureContext(current => current ? { ...current, retrievalPlan } : current);
  };
  const prepareFeatureQueries = async () => {
    if (!featureContext || isPreparingQueries) return;
    const runningOperation = operation.begin();
    setIsPreparingQueries(true);
    setError("");
    try {
      const response = await operation.request("/api/agent/patent-search-strategy", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-report-mode": "feature-semantic" },
        body: JSON.stringify({ action: "generate-formula-feature-queries", ...featureContext }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "生成检索条件失败");
      updateFeaturePlan(data.retrievalPlan);
      setStep(2);
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "生成检索条件失败");
    } finally {
      operation.finish(runningOperation);
      setIsPreparingQueries(false);
    }
  };
  const generateFormula = (template = selectedTemplate) => {
    if (template !== "keywords-only" && !ipcList.length) template = "keywords-only";
    if (!readyForFormula && template !== "ipc-only") return showError("请至少保留一个关键词");
    try {
      setFormula(buildFormula(template, keywords, ipcList, keywordGroups));
    } catch (error) {
      return showError(error instanceof Error ? error.message : "生成检索式失败");
    }
    setSelectedTemplate(template);
    setConfirmed(false);
    setSearchTermsChanged(false);
  };
  const runFeatureSearch = async (offset: number, filter: ResultFilter) => {
    const context = step === 3 ? featureResult : featureContext;
    if (resultsBusy || !context) return;
    const { disclosure, retrievalPlan } = context;
    if (!isFeatureSearchReady(retrievalPlan)) return showError("请先返回上一步核对检索条件");
    const unified = step !== 3 || !!exploration;
    const routeIds = filter.routeId || filter.featureId || filter.method
      ? filterResultSources(unified ? filterSources : featureResultSources(retrievalPlan), filter).map(source => source.id) : undefined;
    if (routeIds && !routeIds.length) return showError("所选来源不可用，请重新选择");
    // 游标只属于当前结果范围。切换筛选或重新运行时始终从第一页开始。
    const cursor = offset === 0 ? undefined : pageCursors[offset];
    if (offset > 0 && !cursor) return showError("历史记录缺少该页的分页信息，请重新检索");
    const runningOperation = operation.begin();
    setIsSearching(true);
    setError("");
    try {
      const response = await operation.request("/api/agent/patent-search-strategy", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-report-mode": "feature-semantic" },
        body: JSON.stringify({ action: "search-formula-features", disclosure, retrievalPlan, connector, unified,
          routeIds: unified ? undefined : routeIds, routes: unified ? routeIds : undefined, layer: filter.layer,
          roundId: step === 3 && exploration ? savedConversationId : undefined, cursor, offset }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "逐特征检索失败");
      const results: PatentItem[] = data.items.map((item: PatentSearchResult) => ({
        id: item.id, title: item.title, applicant: item.applicant,
        publicationNumber: formatPublicationNumber(item), kind: item.kind, publicationDate: item.pubDate, abstract: item.abstract,
        retrievalRouteIds: item.retrievalRouteIds, passage: item.passage,
      }));
      const snapshot = { disclosure, retrievalPlan, connector, resultFilter: filter, warnings: step === 3 && exploration ? featureResult?.warnings ?? [] : data.warnings || [] };
      setExploration(data.exploration);
      const cursors = offset === 0 ? {} as Record<string, string> : { ...pageCursors };
      if (data.nextCursor) cursors[offset + SEARCH_PAGE_SIZE] = data.nextCursor;
      else delete cursors[offset + SEARCH_PAGE_SIZE];
      setPageCursors(cursors);
      setFeatureResult(snapshot);
      setSearchResults(results);
      setSearchOffset(offset);
      setTotal(data.total);
      setConfirmed(false);
      setStep(3);
      try {
        await saveSearchHistory({ nextConfirmed: false, featureSearch: snapshot, round: data.exploration, results, resultTotal: data.total, resultOffset: offset, cursors });
      } catch (cause) {
        if (!isOperationAbort(cause)) setError(`已取得检索结果，但历史记录未保存：${cause instanceof Error ? cause.message : "请重试保存"}`);
      }
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "逐特征检索失败");
    } finally {
      operation.finish(runningOperation);
      setIsSearching(false);
    }
  };
  // 对已展示的结果保存确认状态时，避免后发的筛选或翻页请求被旧快照覆盖。
  const saveVisiblePage = async (nextConfirmed: boolean, results = searchResults, resultOffset = searchOffset,
    featureSearch = featureResult, resultTotal = total) => {
    setIsSavingPage(true);
    try {
      await saveSearchHistory({ nextConfirmed, results, resultOffset, featureSearch, resultTotal });
      setConfirmed(nextConfirmed);
    } catch (cause) {
      showError(cause instanceof Error ? cause.message : "保存检索记录失败");
    } finally {
      setIsSavingPage(false);
    }
  };
  const runSearch = async (offset = 0, nextFilter?: ResultFilter) => {
    const filter = nextFilter ?? (step === 3 ? resultFilter : {});
    if (featureResult?.candidates && step === 3) {
      // 旧库的固定候选列表只能在快照内筛选，保留原始候选方便清除筛选。
      const allowed = new Set(filterResultSources(resultSources, filter).map(source => source.id));
      const candidates = filter.routeId || filter.featureId || filter.method
        ? featureResult.candidates.flatMap(item => {
          const ids = item.retrievalRouteIds?.filter(id => allowed.has(id));
          return ids?.length ? [{ ...item, retrievalRouteIds: ids }] : [];
        }) : featureResult.candidates;
      const results = candidates.slice(offset, offset + SEARCH_PAGE_SIZE);
      const snapshot = { ...featureResult, resultFilter: filter };
      setFeatureResult(snapshot);
      setSearchResults(results);
      setTotal(candidates.length);
      setSearchOffset(offset);
      return saveVisiblePage(!nextFilter && confirmed, results, offset, snapshot, candidates.length);
    }
    if (featureContext) return runFeatureSearch(offset, filter);
    const unified = step !== 3 || !!exploration;
    if (!formula.trim()) return showError("请先生成或填写检索式");
    setStep(3);
    const runningOperation = operation.begin();
    setIsSearching(true);
    if (offset === 0) setConfirmed(false);
    setError("");
    try {
      const response = await operation.request("/api/report/patent-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formula: unified ? simplified : filteredFormula(simplified, resultSources, filter),
          unified, roundId: step === 3 && exploration ? savedConversationId : undefined, layer: filter.layer,
          routes: unified && (filter.routeId || filter.method) ? filterResultSources(filterSources, filter).map(source => source.id) : undefined,
          limit: SEARCH_PAGE_SIZE,
          offset,
          browseAll: Boolean(offset === 0 || pageCursors[offset]),
          cursor: pageCursors[offset],
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "检索失败");
      const items = Array.isArray(data.items) ? data.items : [];
      const mappedResults = items.map(
        (item: PatentSearchResult) => ({
          id: item.id,
          title: item.title,
          applicant: item.applicant,
          publicationNumber: formatPublicationNumber(item),
          kind: item.kind,
          publicationDate: item.pubDate || item.appDate,
          abstract: item.abstract,
          passage: item.passage,
          retrievalRouteIds: data.exploration ? item.retrievalRouteIds : strategyPageSourceIds(resultSources, filter, item),
        }),
      );
      const resultTotal = Number(data.total) || 0;
      const cursors = offset === 0 ? {} as Record<string, string> : { ...pageCursors };
      if (data.nextCursor) cursors[offset + SEARCH_PAGE_SIZE] = data.nextCursor;
      else delete cursors[offset + SEARCH_PAGE_SIZE];
      setPageCursors(cursors);
      const resultOffset =
        Number.isInteger(data.offset) && data.offset >= 0
          ? data.offset
          : offset;
      await saveSearchHistory({
        nextConfirmed: false,
        results: mappedResults, round: data.exploration,
        filter,
        resultTotal,
        resultOffset,
        cursors,
      });
      setExploration(data.exploration);
      setSearchResults(mappedResults);
      setManualFilter(filter);
      setTotal(resultTotal);
      setSearchOffset(resultOffset);
    } catch (caught) {
      if (isOperationAbort(caught)) return;
      if (offset === 0) {
        setSearchResults([]);
        setTotal(0);
        setSearchOffset(0);
      }
      showError(caught instanceof Error ? caught.message : "检索失败");
    } finally {
      operation.finish(runningOperation);
      setIsSearching(false);
    }
  };

  const sourceControls = {
    sources: filterSources, snapshot: exploration, value: resultFilter,
    disabled: resultsBusy || (!!featureResult?.candidates && !resultFilter.routeId && !resultFilter.featureId && !resultFilter.method
      && !featureResult.candidates.some(item => item.retrievalRouteIds?.length)),
    onChange: (next: ResultFilter) => {
      resultsTop.current?.focus({ preventScroll: true });
      resultsTop.current?.scrollIntoView({ block: "start" });
      void runSearch(0, next);
    },
  };

  return (
    <div
      className={cn(
        "flex flex-col",
        embedded
          ? "min-h-0 flex-1 overflow-hidden"
          : "min-h-screen bg-background",
      )}
      data-inline-search-formula={embedded || undefined}
    >
      <WorkspaceHeader
        title="检索式生成"
        subtitle={isRestoring ? "正在恢复检索记录…" : fileName}
        backDisabled={isParsing || isPreparingQueries || resultsBusy || isRestoring}
        onBack={() => (onBack ? onBack() : router.push("/qa"))}
      />
      <nav
        aria-label="检索式生成步骤"
        className="shrink-0 px-4 py-3 sm:px-6 sm:py-4"
      >
        <div className="mx-auto flex w-fit flex-wrap items-center justify-center gap-2 text-sm">
          {(["确认技术特征", "确认检索条件", "检索相关文件"] as const).map(
            (label, index) => {
              const number = (index + 1) as Step;
              return (
                <div key={label} className="flex items-center gap-2">
                  <span
                    className={cn(
                      "flex h-7 w-7 items-center justify-center rounded-full",
                      step >= number
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {step > number ? <Check className="h-4 w-4" /> : number}
                  </span>
                  <span
                    className={cn(
                      "hidden sm:inline",
                      step >= number
                        ? "text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {label}
                  </span>
                  {index < 2 && <span className="mx-1 h-px w-5 bg-border" />}
                </div>
              );
            },
          )}
        </div>
      </nav>
      <main
        className={cn(
          "relative mx-auto w-full min-w-0 max-w-5xl flex-1 p-4 sm:p-6",
          embedded && "min-h-0 overflow-y-auto",
        )}
      >
        {isRestoring && (
          <section className="space-y-3">
            <h2 className="text-xl font-semibold">检索相关文件</h2>
            <p className="text-sm text-muted-foreground">查看本次检索式与匹配的专利文献。</p>
            <AlertMessage loading>正在恢复检索结果…</AlertMessage>
          </section>
        )}
        {error && step !== 2 && (
          <AlertMessage tone="error" className="mb-5">{error}</AlertMessage>
        )}
        {!isRestoring && step === 1 && (
          <div className="space-y-6">
            <section className="space-y-5 rounded-xl border bg-card p-6">
              <div>
                <h2 className="text-xl font-semibold">准备检索材料</h2>
                <p className="mt-1 text-sm text-muted-foreground">上传交底书或直接输入技术方案，系统会提取技术特征，供你对照原文核对。</p>
                {isParsing && <FormulaProgress stage="features" />}
              </div>
              <DisclosureInputMethod mode={inputMode} text={disclosureText} onModeChange={mode => { setInputMode(mode); setFeatureContext(null); setFeatureResult(null); setIsDisclosureParsed(false); }} onTextChange={text => { setDisclosureText(text); setFeatureContext(null); setFeatureResult(null); setIsDisclosureParsed(false); }} disabled={isParsing || isPreparingQueries} />
              {inputMode === "file" && <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-muted/20 px-4 py-8 text-center"
                onDragOver={event => event.preventDefault()}
                onDrop={event => {
                  event.preventDefault();
                  if (isParsing || isPreparingQueries) return;
                  if (event.dataTransfer.files.length > 1) return setError("每次请选择一份专利交底书。");
                  chooseDisclosure(event.dataTransfer.files[0]);
                }}>
                <Upload className="size-7 text-muted-foreground" aria-hidden="true" />
                <p className="font-medium">选择或拖入专利交底书</p>
                <p className="text-sm text-muted-foreground">支持 DOC、DOCX、PDF、TXT，文件大小不超过 10 MB。</p>
                <Button variant="outline" disabled={isParsing || isPreparingQueries} onClick={() => fileInput.current?.click()}>{selectedFile || featureContext ? "更换交底书" : "选择交底书"}</Button>
                <input ref={fileInput} type="file" accept=".doc,.docx,.pdf,.txt" aria-label="上传专利交底书" className="hidden"
                  onChange={event => { chooseDisclosure(event.target.files?.[0]); event.target.value = ""; }} />
              </div>}
              {inputMode === "file" && selectedFile && <div className="flex items-center gap-3 rounded-lg bg-muted/50 p-3 text-sm">
                <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">{selectedFile.name}</span>
                <Button variant="ghost" size="icon" aria-label="移除已选交底书" disabled={isParsing} onClick={() => setSelectedFile(null)}><Trash2 className="size-4" /></Button>
              </div>}
              <Button aria-busy={isParsing} disabled={(inputMode === "file" ? !selectedFile : disclosureText.trim().length < 20) || isParsing || isPreparingQueries} onClick={() => void parseDisclosure(selectedFile || undefined)}>
                {isParsing && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
                {isParsing ? "正在提取技术特征…" : "开始提取技术特征"}
              </Button>
            </section>
            {featureContext && !isParsing ? <section className="space-y-4 rounded-xl border bg-card p-6">
              <h2 className="text-xl font-semibold">确认技术特征</h2>
              <p className="text-sm text-muted-foreground">请对照原文核对技术特征。下一步将为一级技术特征生成关键词、IPC 和检索式。</p>
              {isPreparingQueries && <FormulaProgress stage="queries" />}
              <ReportFeatureSearchEditor plan={featureContext.retrievalPlan} onChange={updateFeaturePlan} disabled={isPreparingQueries} stage="features" />
            </section> : !featureContext && isDisclosureParsed && <SearchTermsEditor
              key={fileName}
              featureText={inputMode === "text" ? disclosureText.slice(0, 2000) : undefined}
              ipcCodes={ipcList.map((item) => item.code)}
              keywords={keywords}
              keywordGroups={keywordGroups}
              disabled={isParsing}
              onIpcCodesChange={(codes) => {
                setIpcList(
                  codes.map(
                    (code) =>
                      ipcList.find((item) => item.code === code) || {
                        code,
                        name: "手动添加",
                      },
                  ),
                );
                setFormula("");
                setSearchTermsChanged(true);
              }}
              onKeywordsChange={(words, groups) => {
                setKeywords(words);
                setKeywordGroups(groups);
                setFormula("");
                setSearchTermsChanged(true);
              }}
              onError={showError}
            />}
          </div>
        )}
        {step === 2 && featureContext && (
          <section className="space-y-4 rounded-xl border bg-card p-6">
            <h2 className="text-xl font-semibold">确认检索条件</h2>
            {isSearching && <AlertMessage loading>正在按已确认的检索条件查找专利，请稍候…</AlertMessage>}
            <ReportFeatureSearchEditor plan={featureContext.retrievalPlan} sourceText={(inputMode === "text" ? disclosureText : "") || featureContext.disclosure.sourceBlocks?.map(block => block.text).join("\n\n") || featureContext.disclosure.technicalSolution} onChange={updateFeaturePlan} disabled={isSearching} stage="queries" />
            <div className="flex flex-wrap items-center justify-end gap-3">
              {featureContext.retrievalPlan.routes.length > 1 && <label className="flex items-center gap-2 text-sm">
                运行检索时
                <select aria-label="技术特征连接方式" className="h-9 rounded-lg border bg-card px-2" value={connector}
                  disabled={isSearching} onChange={e => setConnector(e.target.value === "AND" ? "AND" : "OR")}>
                  <option value="OR">OR 逐特征检索</option><option value="AND">AND 组合检索</option>
                </select>
              </label>}
              <ReportFormulaPicker plan={featureContext.retrievalPlan} formula="" newTab
                disabled={isSearching || featureContext.retrievalPlan.routes.some(route => route.formulaMode === "manual" && !route.formula)}
                onConfirm={(value, labels) => {
                  try { openFormulaInWorkbench(value, labels, featureContext.disclosure.technicalSolution); }
                  catch (error) { showError(error instanceof Error ? error.message : "无法打开专利检索"); }
                }} />
            </div>
          </section>
        )}
        {step === 2 && !featureContext && (
          <div className="space-y-6">
            <section className="rounded-xl border bg-card p-6">
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">检索式</h2>
                <select aria-label="检索方式" value={ipcList.length ? selectedTemplate : "keywords-only"}
                  className="mr-auto h-9 rounded-md border bg-background px-3 text-sm"
                  disabled={isSearching} onChange={event => {
                    const template = templates.find(item => item.id === event.target.value);
                    if (template) generateFormula(template.id);
                  }}>
                  {templates.map(template => <option key={template.id} value={template.id}
                    disabled={template.id !== "keywords-only" && !ipcList.length}>{template.name}</option>)}
                </select>
                <ApplyFormulaButton formula={simplified} disabled={isSearching} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigator.clipboard.writeText(simplified)}
                  disabled={!formula}
                >
                  <Copy className="mr-1 h-4 w-4" />
                  复制
                </Button>
              </div>
              <FormulaOperatorEditor formula={formula} onChange={setFormula} />
              <Textarea
                value={formula}
                onChange={(event) => {
                  setFormula(event.target.value);
                }}
                placeholder="选择模板后自动生成，也可直接编辑"
                className="mt-3 min-h-36 font-mono text-sm"
              />
              <FormulaSimplificationPreview original={formula} simplified={simplified} />
              <p className="mt-3 text-sm text-muted-foreground">
                检索式可编辑；运行时会按标题、摘要及 IPC/CPC 字段查询专利库。
              </p>
            </section>
          </div>
        )}
        {!isRestoring && step === 3 && (
          <div className="space-y-5">
            {isSearching && <section className="space-y-3">
              <h2 className="text-xl font-semibold">检索相关文件</h2>
              <p className="text-sm text-muted-foreground">查看本次检索式与匹配的专利文献。</p>
              <AlertMessage loading>正在检索相关专利文件…</AlertMessage>
            </section>}
            <div className="rounded-xl border bg-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">当前检索式</p>
                {featureResult && featureResult.retrievalPlan.routes.length > 1 && (
                  <ApplyFormulaButton formula={featurePlanFormula(featureResult.retrievalPlan, featureResult.connector)} connector={featureResult.connector} sources={resultSources} solution={featureResult.disclosure.technicalSolution} disabled={isSearching} combined />
                )}
              </div>
              {featureResult ? (
                <ul className="mt-2 space-y-2 text-sm">
                  {resultSources.map(source => (
                    <li key={source.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 break-all font-mono">{source.label}：{source.formula}</span>
                      <ApplyFormulaButton formula={source.formula} sources={[source]} solution={featureResult.disclosure.technicalSolution} label={source.label} disabled={isSearching} />
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="break-all font-mono text-sm">{simplified}</p>
                  <ApplyFormulaButton formula={simplified} disabled={isSearching} />
                </div>
              )}
            </div>
            {featureResult?.warnings?.map((warning, index) => <AlertMessage key={index} tone="warning">{warning}</AlertMessage>)}
            {!featureResult && exploration?.partial && <AlertMessage tone="warning">
              {exploration.status === "ready" ? "本轮语义检索达到资源预算或时限，仅展示已完成的结果。可缩小检索范围后重试。" : "语义检索暂不可用，本轮仅显示检索式命中结果。"}
            </AlertMessage>}
            {featureResult?.candidates && <p className="text-sm text-muted-foreground">旧版记录仅展示已保存的候选文献。返回上一步可重新检索全部结果。</p>}
            <div ref={resultsTop} tabIndex={-1} className="scroll-mt-3 outline-none empty:mb-0">
              <ResultSourceFilter {...sourceControls} />
            </div>
            {!isSearching && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold">检索结果（{total}）</h2>
                  {confirmed && (
                    <span className="flex items-center gap-1 text-sm text-primary">
                      <Check className="h-4 w-4" />
                      已确认
                    </span>
                  )}
                </div>
                {searchResults.length ? (
                  <>
                    <PatentSearchResults
                      results={searchResults}
                      searchFormulaConversationId={savedConversationId}
                    />
                    {total > SEARCH_PAGE_SIZE && (
                      <nav
                        aria-label="检索结果分页"
                        className="flex flex-wrap items-center justify-center gap-3 pt-2"
                      >
                        <Button
                          variant="outline"
                          disabled={resultsBusy || searchOffset === 0}
                          onClick={() =>
                            void runSearch(
                              Math.max(0, searchOffset - SEARCH_PAGE_SIZE),
                            )
                          }
                        >
                          <ArrowLeft className="mr-1 h-4 w-4" />
                          上一页
                        </Button>
                        <span
                          aria-live="polite"
                          className="text-sm text-muted-foreground"
                        >
                          第 {Math.floor(searchOffset / SEARCH_PAGE_SIZE) + 1} /
                          {Math.ceil(total / SEARCH_PAGE_SIZE)} 页 · 每页
                          {SEARCH_PAGE_SIZE} 条
                        </span>
                        <Button
                          variant="outline"
                          disabled={
                            resultsBusy ||
                            searchOffset + SEARCH_PAGE_SIZE >= total
                          }
                          onClick={() =>
                            void runSearch(searchOffset + SEARCH_PAGE_SIZE)
                          }
                        >
                          下一页
                          <ArrowRight className="ml-1 h-4 w-4" />
                        </Button>
                      </nav>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                    未找到匹配专利，可返回上一步调整关键词后重新检索。
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </main>
      <div
        className={cn(
          "shrink-0 border-t bg-background px-4 py-3 sm:px-6",
          isRestoring && "invisible",
        )}
        data-search-formula-stage-action
      >
        {step === 2 && error && (
          <AlertMessage tone="error" className="mx-auto mb-3 max-w-4xl">{error}</AlertMessage>
        )}
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {step > 1 && (
              <Button
                variant="outline"
                size="sm"
                className="text-foreground"
                disabled={resultsBusy || isPreparingQueries}
                onClick={() => setStep((step - 1) as Step)}
              >
                <ArrowLeft className="mr-1 h-4 w-4" />
                上一步
              </Button>
            )}
            {step === 1 && !isParsing && (featureContext || isDisclosureParsed) && (
              <p className="text-sm text-muted-foreground">{featureContext ? "核对技术特征后继续" :
                !readyForFormula ? "请至少保留一个关键词" : "检查关键词和分类号后继续"}</p>
            )}
          </div>
          {step === 1 && featureContext ? (
            <Button aria-busy={isParsing || isPreparingQueries} disabled={isParsing || isPreparingQueries || Boolean(selectedFile) || !isDisclosureParsed || !featureContext.retrievalPlan.targetStructure || !featureContext.retrievalPlan.features.length || featureContext.retrievalPlan.features.some(feature => !feature.text.trim())}
              onClick={() => void prepareFeatureQueries()}>
              {(isParsing || isPreparingQueries) && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
              {isParsing ? "正在提取技术特征…" : isPreparingQueries ? "正在生成一级特征检索条件…" : "下一步：生成检索条件"}
            </Button>
          ) : step === 1 ? (
            <Button
              aria-busy={isParsing}
              disabled={isParsing || !isDisclosureParsed || !readyForFormula}
              onClick={() => {
                setStep(2);
                if (!formula || searchTermsChanged) generateFormula();
              }}
            >
              {isParsing ? "正在提取技术特征…" : "下一步"}
              {isParsing ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
            </Button>
          ) : step === 2 ? (
            <Button disabled={isSearching || (featureContext ? !isFeatureSearchReady(featureContext.retrievalPlan) : !formula.trim())} onClick={() => void runSearch()}>
              {isSearching ? "正在检索…" : "运行检索"}
              {isSearching ? <Loader2 className="ml-1 h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="ml-1 h-4 w-4" />}
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={resultsBusy} onClick={() => setStep(featureContext ? 2 : 1)}>
                调整检索条件
              </Button>
              <Button
                disabled={resultsBusy || !searchResults.length}
                onClick={() => void saveVisiblePage(true)}
              >
                {confirmed ? "结果已确认" : "确认结果"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
