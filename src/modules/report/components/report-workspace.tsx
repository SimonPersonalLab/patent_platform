"use client";
import { AlertMessage } from "@/shared/ui/alert";
import { isOperationAbort, useCancellableOperation } from "@/shared/hooks/use-cancellable-operation";

import { withFormulaDefaults } from "../domain/report-keyword-formula";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEventCallback } from "@/shared/hooks/use-event-callback";
import { useRouter, useSearchParams } from "next/navigation";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { ReportSearchStart, PatentQueryForm, newSearchDraft, type ReportInputMode } from "./report-search-start";
import { keywordInputSchema } from "../domain/keyword-input";
import { ReportMaterials } from "./report-materials";
import { patentNumberForAnalysis } from "@/modules/patents/domain/patent-number";
import { referenceHeaderIssue, type Publication } from "../domain/reference-input";
import { ReportLoadingContext, ReportPageHeader, ReportStepNavigation } from "./report-step-heading";
import { featureExploration } from "@/modules/patent-search/domain/search-units";
import { initialExploration } from "@/modules/patent-search/contracts/exploration";
import { formatPatentPublicationNumber } from "../domain/comparison-summary";
import { ReportPatentSelection, readSelection, saveSelection, type Patent as ResultPatent } from "./report-patent-selection";
import {
  Download,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { ClassificationTable } from "@/modules/report/components/classification-table";
import { PatentQuickAnalysis } from "@/modules/patents/components/patent-quick-analysis";
import { readDisclosureFile, removeDisclosureFile, saveDisclosureFile } from "../client/disclosure-file-cache";
import { validateDisclosureUpload } from "@/modules/report/domain/disclosure-upload";
import type { ClassificationDecisionV2 } from "@/modules/report/contracts/classification-v2";
import { ReportSearchGuidance, ReportWarnings } from "@/modules/report/components/report-search-guidance";
import { singleRouteCombinations } from "../domain/feature-combinations";
import { ReportFormulaPicker } from "./report-formula-picker";
import { ReportFeatureSearchEditor, isFeatureSearchReady } from "./report-feature-search-editor";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import type { ReportWorkflowContext } from "../contracts";
import { SearchTermsEditor } from "@/modules/patent-search/components/search-terms-editor";
import { FormulaProgress, type FormulaStage } from "@/modules/patent-search/components/formula-progress";
import { ReportFormulaPreview, reportFormulaInputKey, type FormulaPreviewValue } from "@/modules/report/components/report-formula-preview";
import {
  ReportEvaluationForm,
  initialReportEvaluation,
} from "@/modules/report/components/report-evaluation-form";
import { ReportPreview } from "@/modules/report/components/report-preview";
import { ReportToolPanel, ReportTools, type ReportTool } from "./report-tools";
import { buildReportPreviewData } from "@/modules/report/domain/report-data";
import { buildScopedAuthorizationBasis } from "../domain/authorization-basis";
import { formatClassificationExplanation, hasRetryableAnalyses } from "@/modules/report/domain/classification-display";
import { applyTargetCategoryEdits, changeCategory, needsSchemeConfirmation, scopeText, withManualScopes, type ManualScope } from "../domain/manual-target-categories";
import { ManualSchemeConfirmation } from "./manual-scheme-confirmation";
import {
  ChatSidebar,
  type SidebarConversation,
} from "@/modules/conversations/components/chat-sidebar";
import { Button } from "@/shared/ui/button";
import { WorkspaceBackButton, WorkspaceTitleBar } from "@/modules/workspace/components/workspace-header";
import { Card, CardContent, CardHeader } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { normalizeInventionName } from "@/modules/disclosure/domain/material-basic-info";
import { Label } from "@/shared/ui/label";
import { reportEvaluationFactsSchema, restoreReportEvaluationDraft } from "@/modules/report/domain/evaluation-confirmation";
import { type SearchReference, checkpoint, formulaViews, initialResults, reportViews, searchViews, type ReportView, type WorkspaceDraft } from "../domain/workspace-draft";
import { recoverWorkspaceDraft, useWorkspaceDraft } from "./use-workspace-draft";
import { useEvaluationDraft } from "./use-evaluation-draft";

type UploadedReference = {
  id: string;
  source: "uploaded";
  fileName: string;
  docNumber: string;
  title: string;
  pubDate?: string;
  abstract: string;
  claims: string;
  description: string;
  drawings: string;
  availableSections: Array<"claims" | "description" | "drawings">;
};

type Classification = NonNullable<ReportWorkflowContext["classifications"]>[number];

type ReportTask = {
  legacy?: boolean;
  operationId?: string | null;
  workflowRunId: string;
  id: string;
  conversationId: string;
  status: string;
  currentStage: string;
  state: any;
  errorMessage: string | null;
  pendingApproval: {
    reportId: string;
    kind:
      | "strategy"
      | "document-selection"
      | "classification-review"
      | "evaluation-input"
      | "final-report";
    title: string;
    data: any;
  } | null;
};

// 保留实际生成的编辑内容。直接检索也会写入 generatedFormula，不能单凭这个字段恢复编辑器。
function readFormulaEditor(task: ReportTask) {
  const state: ReportWorkflowContext | undefined = task.state;
  const data: Partial<ReportWorkflowContext> | undefined =
    task.pendingApproval?.kind === "strategy" ? task.pendingApproval.data : undefined;
  const keywordPlan = state?.keywordPlan;
  const manual = data?.manualSearch ?? state?.manualSearch;
  if (state?.directReport || (manual && !keywordPlan)) return null;
  const strategy = keywordPlan ? manual : data?.strategy ?? state?.strategy;
  if (!strategy) return null;
  const plan = keywordPlan ?? data?.retrievalPlan ?? state?.retrievalPlan;
  return {
    id: task.id,
    byKeyword: !!keywordPlan,
    strategy: { ...strategy, topic: normalizeInventionName(strategy.topic || "") },
    plan: plan?.mode === "feature-semantic" ? plan : null,
    disclosure: data?.disclosure ?? state?.disclosure,
    ipcDescriptions: data?.ipcDescriptions ?? state?.ipcDescriptions,
    savedPreview: undefined as { formula: string; mode?: FormulaPreviewValue["mode"] } | undefined,
    initialFormula: data?.generatedFormula ?? state?.generatedFormula ?? "",
  };
}

type WorkspaceHistory = {
  draft?: WorkspaceDraft;
  file?: File;
  recovered?: boolean;
  revision?: number;
  roles?: Partial<Record<"restoredSearch" | "formula" | "search" | "report" | "materials", string>>;
  tasks?: ReportTask[];
};

function reportData(task: ReportTask | null) {
  return task?.pendingApproval?.kind === "final-report"
    ? { ...task.state, ...task.pendingApproval.data } : task?.state;
}

function reportSolution(task: ReportTask | null): string {
  const disclosure = task?.state?.disclosure;
  const pending = task?.pendingApproval?.kind === "strategy" ? task.pendingApproval.data?.disclosure : undefined;
  return disclosure?.technicalSolution?.trim() || pending?.technicalSolution?.trim()
    || disclosure?.keyTechnicalFeatures?.join("，").trim() || pending?.keyTechnicalFeatures?.join("，").trim() || "";
}

function asReference({ id, title, docNumber, kind, country, pubDate }: SearchReference): SearchReference {
  return { id, title: (title || "").slice(0, 1000), docNumber: docNumber || "", kind: kind || "", country, pubDate: pubDate || "" };
}

function candidates(task: ReportTask | null): ResultPatent[] {
  const pending = task?.pendingApproval;
  return (pending?.kind === "document-selection" ? pending.data?.items : undefined)
    ?? task?.state?.searchResult?.items ?? [];
}

function reportPage(task: ReportTask | null): ReportView {
  // 提交后服务端会清空 pendingApproval，但仍保留提交前的阶段和数据。
  const approvalKind = task?.pendingApproval?.kind ?? (task?.status === "active" && task.state ? task.currentStage : undefined);
  if (task?.status === "completed" || approvalKind === "final-report") return "preview";
  if (approvalKind === "evaluation-input") return "evaluation";
  if (approvalKind === "classification-review") return "review";
  return "materials";
}

function savedConditions(task: ReportTask | null) {
  const state = reportData(task);
  if (state?.directReport) return newSearchDraft();
  const pending = task?.pendingApproval?.kind === "strategy" ? task.pendingApproval.data : null;
  const manual = pending?.manualSearch ?? state?.manualSearch;
  if (manual?.exploration?.mode === "semantic") return newSearchDraft("", manual);
  return newSearchDraft(manual?.formula || pending?.generatedFormula || state?.generatedFormula || "",
    manual ?? pending?.strategy ?? state?.strategy);
}

const stageName = (stage: string) => {
  const progress = /^classification:(evidence|combination|decide|verify):(\d+):(\d+):(\d+)$/.exec(stage);
  if (progress) {
    const name = { evidence: "提取文献证据", combination: "核查跨文献组合", decide: "判断文献类型", verify: "独立核对结论" }[progress[1]];
    return `${name}（已处理 ${progress[2]}/${progress[3]} 篇${progress[4] !== "0" ? `，${progress[4]} 篇未完成` : ""}）`;
  }
  return ({
    initializing: "准备报告",
    "prepare-report-strategy": "提取材料与准备检索条件",
    strategy: "检索相关专利",
    "document-selection": "比对已选文献",
    "search-report-patents": "检索相关文献",
    "screen-report-candidates": "摘要初筛",
    "classify-report-documents": "自动判断文献类型",
    "classification-review": "准备提案评估",
    "review-report-classifications": "核对文献分类",
    "prepare-report-evaluation": "准备提案评估",
    "collect-report-evaluation-input": "准备提案评估",
    "evaluation-input": "生成报告预览",
    "evaluate-report-proposal": "评估提案",
    "generate-report-conclusion": "生成报告预览",
    "final-report": "准备 Word 文件",
    "confirm-final-report": "准备 Word 文件",
    completed: "准备 Word 文件",
    failed: "处理失败",
    cancelled: "已取消",
  })[stage] || "处理报告";
};

export function ReportWorkspace({
  embedded = false,
  active = true,
  landingTool = "formula",
  initialSearch,
  initialConversationId,
  requestKey = 0,
  onExit,
  onActiveConversationChange,
  onBusyChange,
  onRefreshConversations,
}: {
  embedded?: boolean;
  active?: boolean;
  landingTool?: ReportTool;
  initialSearch?: SearchStrategy;
  initialConversationId?: string | null;
  requestKey?: number;
  onExit?: () => void;
  onActiveConversationChange?: (conversationId: string | null) => void;
  onBusyChange?: (busy: boolean) => void;
  onRefreshConversations?: () => void;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const requestedConversationId =
    initialConversationId === undefined
      ? searchParams.get("conversationId")
      : initialConversationId;
  const [conversations, setConversations] = useState<SidebarConversation[]>([]);
  const [initialLoading, setInitialLoading] = useState(!!requestedConversationId);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [report, setReport] = useState<ReportTask | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState<string>();
  const [fileWarning, setFileWarning] = useState("");
  const [chosenTool, setChosenTool] = useState<ReportTool | null>(null);
  // 执行中的任务和三个模块各自保留的结果分开，编辑上游不会替换已生成的报告。
  const [formulaTask, setFormulaTask] = useState<ReportTask | null>(null);
  const [searchTask, setSearchTask] = useState<ReportTask | null>(null);
  const [analysis, setAnalysis] = useState<ReportTask | null>(null);
  const [materialTask, setMaterialTask] = useState<ReportTask | null>(null);
  const [materialIds, setMaterialIds] = useState<string[]>([]);
  const [reportView, setReportView] = useState<ReportView>("materials");
  const [searchView, setSearchView] = useState<"conditions" | "results">("conditions");
  const [resultView, setResultView] = useState(initialResults);
  const [grouped, setGrouped] = useState<boolean | undefined>(initialSearch ? false : undefined);
  const [applied, setApplied] = useState<ReportTask | null>(null);
  const restoring = useRef<WorkspaceHistory | null>(null);
  const workspaceSave = useWorkspaceDraft();
  const [incomingSolution, setIncomingSolution] = useState(initialSearch?.exploration?.solutionText ?? initialSearch?.exploration?.semanticText ?? "");
  const [queryDraft, setQueryDraft] = useState<SearchStrategy | null>(() => initialSearch ? newSearchDraft(initialSearch.formula, initialSearch) : null);
  const [confirmedFormula, setConfirmedFormula] = useState("");
  const [solutionEdit, setSolutionEdit] = useState<string | null>(null);
  const [editedFormulaId, setEditedFormulaId] = useState<string>();
  const [parsedSource, setParsedSource] = useState<{ source: File | string; solution: string } | null>(null);
  const [numbers, setNumbers] = useState("");
  const [publications, setPublications] = useState<Publication[]>([]);
  const [picked, setPicked] = useState<SearchReference[]>([]);
  const [favorites, setFavorites] = useState<SearchReference[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [formulaView, setFormulaView] = useState<"source" | "editor">("source");
  const [materialStatus, setMaterialStatus] = useState("");
  const [inputMode, setInputMode] = useState<ReportInputMode>("text");
  const [disclosureDraft, setDisclosureDraft] = useState<string | null>(null);
  const [keywordText, setKeywordText] = useState("");
  const [busy, setBusy] = useState(false);
  const [formulaStage, setFormulaStage] = useState<FormulaStage | null>(null);
  const operation = useCancellableOperation();
  const [error, setError] = useState("");
  const [formulaEditor, setFormulaEditor] = useState<ReturnType<typeof readFormulaEditor>>(null);
  const strategy = formulaEditor?.strategy;
  const featurePlan = useMemo(() => formulaEditor?.plan ? withFormulaDefaults(formulaEditor.plan) : null, [formulaEditor?.plan]);
  const chooseFeatures = !!featurePlan && featurePlan.preparationStage !== "features";
  const updateStrategy = (changes: Partial<SearchStrategy>) =>
    setFormulaEditor(current => current && { ...current, strategy: { ...current.strategy, ...changes } });
  const setFeaturePlan = (plan: RetrievalPlan) =>
    setFormulaEditor(current => current && { ...current, plan });
  const [previewLoading, setPreviewLoading] = useState(false);
  const [formulaPreview, setFormulaPreview] = useState<FormulaPreviewValue>({ inputKey: "", formula: "", ready: false });
  const scrollRef = useRef<HTMLDivElement>(null);
  const [uploadedReferences, setUploadedReferences] = useState<
    UploadedReference[]
  >([]);
  const [classifications, setClassifications] = useState<Classification[]>([]);
  const [manualScopes, setManualScopes] = useState<ManualScope[]>([]);
  const [confirmingScheme, setConfirmingScheme] = useState(false);
  const [targetCategoryEdits, setTargetCategoryEdits] = useState<Array<{ targetId: string; documentId: string; category: Classification["classification"]["category"] }>>([]);
  const [evaluation, setEvaluation] = useState(initialReportEvaluation);
  const evaluationDraftSave = useEvaluationDraft(analysis?.id, analysis?.pendingApproval?.kind === "evaluation-input" && !busy);
  const [conclusion, setConclusion] = useState("");
  const downloadAfterApproval = useRef<string | null>(null);
  const pending = report?.pendingApproval;
  const state: ReportWorkflowContext | undefined = reportData(analysis);
  const excludedReferences = [...(state?.excludedSearchPatents ?? []), ...(state?.excludedUploadedReferences ?? [])];
  const selectionItems = candidates(searchTask);
  const savedSolution = reportSolution(formulaTask) || reportSolution(searchTask) || incomingSolution;
  const disclosureText = disclosureDraft ?? (formulaTask?.state?.keywordPlan ? "" : savedSolution);
  // 创建接口返回后，后台仍需将检索方案推进到可编辑状态。
  const savingFormula = report?.status === "active" && report.currentStage === "prepare-report-strategy" && !pending;
  const progressStage = formulaStage ?? (savingFormula && !error ? "save" : null);

  const loadConversations = useEventCallback(async (signal?: AbortSignal) => {
    // 历史列表刷新独立于业务操作，取消模型任务不能同时取消列表加载。
    const response = await fetch("/api/agent/conversations?summary=1", {
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) return;
    const payload = (await response.json()) as { items: SidebarConversation[] };
    if (signal?.aborted) return;
    setConversations(payload.items);
    onRefreshConversations?.();
  });

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadConversations(controller.signal).catch((cause) => {
      if (controller.signal.aborted || isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "读取历史记录失败，请重试");
    });
    return () => controller.abort();
  }, [active, loadConversations]);

  useEffect(() => {
    onBusyChange?.(busy || savingFormula);
  }, [busy, savingFormula, onBusyChange]);

  useEffect(() => {
    onActiveConversationChange?.(activeConversationId);
  }, [activeConversationId, onActiveConversationChange]);

  const clearToolDrafts = (history?: WorkspaceHistory) => {
    restoring.current = history ?? null;
    workspaceSave.reset(history?.revision ?? 0, history?.recovered ? undefined : history?.draft);
    setApplied(null);
    setAnalysis(null);
    setMaterialTask(null);
    setMaterialIds([]);
    setFormulaTask(null);
    setSearchTask(null);
    setReportView("materials");
    setResultView(initialResults);
    setGrouped(undefined);
    setClassifications([]);
    setTargetCategoryEdits([]);
    setManualScopes([]);
    setConfirmingScheme(false);
    setEvaluation(initialReportEvaluation);
    setConclusion("");
    setFormulaPreview({ inputKey: "", formula: "", ready: false });
    downloadAfterApproval.current = null;
    setChosenTool(null);
    setFormulaView("source");
    setFormulaEditor(null);
    setSearchView("conditions");
    setSolutionEdit(null);
    setEditedFormulaId(undefined);
    setParsedSource(null);
    setNumbers("");
    setPublications([]);
    setQueryDraft(null);
    setIncomingSolution("");
    setConfirmedFormula("");
    setSelection([]);
    setPicked([]);
    setFavorites(history?.draft?.search.favorites ?? []);
    setUploadedReferences([]);
    setFile(history?.file ?? null);
    setFileKey(history?.draft?.formula.fileKey);
    setFileWarning(history?.draft?.formula.mode === "file" && !history.file
      ? "当前浏览器没有原交底书。已保留历史提取内容，如需使用原文件重新生成，请重新选择文件。" : "");
    setDisclosureDraft(null);
    setKeywordText("");
    setInputMode("text");
  };

  function restoreAnalysis(task: ReportTask, draft?: WorkspaceDraft["report"]) {
    const saved = reportData(task);
    const approval = task.pendingApproval;
    const data = approval?.kind === "classification-review" ? approval.data : undefined;
    const rows: Classification[] = Array.isArray(data) ? data : saved?.classifications ?? [];
    setAnalysis(task);
    const page = reportPage(task);
    // 数据库中的旧记录可能仍指向已移除的完成页，此时回到当前任务可用的最后一页。
    const index = draft ? reportViews.indexOf(draft.view) : -1;
    setReportView(index >= 0 && index <= reportViews.indexOf(page) ? reportViews[index] : page);
    setClassifications(rows.map(item => {
      const edit = draft?.categories.find(entry => entry.id === item.patent.id);
      return edit ? { ...item, classification: changeCategory(item.classification, edit.category) } : item;
    }));
    setTargetCategoryEdits(draft?.targetEdits ?? []);
    setManualScopes(draft?.manualScopes ?? []);
    setConfirmingScheme(false);
    setEvaluation(draft?.evaluation ?? restoreReportEvaluationDraft(saved, approval?.kind === "evaluation-input" ? approval.data || {} : {}));
    setConclusion(draft?.conclusion ?? saved?.conclusion ?? "");
  }

  function restoreSearch(task: ReportTask, draft?: WorkspaceDraft["search"]) {
    const items = candidates(task);
    setSearchTask(task);
    setSearchView(draft?.view ?? (reportPage(task) === "materials" ? "results" : "conditions"));
    setPicked(draft?.picked ?? []);
    setSelection(draft ? draft.selection.filter(id => items.some(item => item.id === id) || draft.picked?.some(item => item.id === id))
      : readSelection(task.workflowRunId, items, task.state?.selectedPatentIds || []));
    setResultView(draft ? { page: draft.page, filter: draft.filter, onlySelected: draft.onlySelected, resultFilter: draft.resultFilter, channel: draft.channel, cursors: draft.cursors, against: draft.against } : initialResults);
  }

  function restoreHistory(current: ReportTask, history: WorkspaceHistory) {
    const { draft, roles } = history;
    const tasks = [current, ...(history.tasks || [])];
    const taskFor = (role: keyof NonNullable<WorkspaceHistory["roles"]>) =>
      tasks.find(task => task.id === roles?.[role]) ?? null;
    const ready = current.status === "completed" || current.status === "awaiting_approval";
    const formula = taskFor("formula") ?? (ready && readFormulaEditor(current) ? current : null);
    const restored = draft?.checkpoint === checkpoint(current) ? taskFor("restoredSearch") : null;
    const search = restored ?? taskFor("search") ?? (ready && !current.state?.directReport &&
      (current.state?.searchResult || current.pendingApproval?.kind === "document-selection") ? current : null);
    const resumingReport = current.status === "active" && reportPage(current) !== "materials";
    const output = resumingReport ? current : taskFor("report") ?? (ready && reportPage(current) !== "materials" ? current : null);
    const same = draft?.checkpoint === checkpoint(current);
    const f = draft?.formula.id === (formula?.id ?? null) ? draft?.formula : undefined;
    const q = draft?.search.id === (search?.id ?? null) ? draft?.search : undefined;
    const reportMatches = draft?.report.id === (output?.id ?? null) &&
      (!output || !draft?.report.checkpoint || draft.report.checkpoint === checkpoint(output) ||
        (resumingReport && draft.report.checkpoint === checkpoint({ ...current, status: "awaiting_approval" })));
    const r = reportMatches ? draft?.report : undefined;
    const editor = formula && readFormulaEditor(formula);
    setFormulaTask(formula);
    setFormulaEditor(editor && f ? { ...editor, strategy: f.strategy ?? editor.strategy, plan: f.plan ?? editor.plan,
      savedPreview: f.preview !== undefined ? { formula: f.preview, mode: f.previewMode } : undefined } : editor);
    setFormulaView(f?.view ?? (current.pendingApproval?.kind === "strategy" ? "editor" : "source"));
    setConfirmedFormula(f?.confirmed ?? "");
    // 后台可能在用户离开后完成生成。新编辑器使用新结果，输入区仍取当时的原文。
    const source = f ?? (draft?.checkpoint.startsWith(formula?.id + "/") ? draft.formula : undefined);
    setKeywordText(source?.keywords ?? formula?.state?.keywordPlan?.features?.[0]?.text ?? "");
    const missingFile = source?.mode === "file" && !history.file;
    setInputMode(missingFile ? "text" : source?.mode ?? (formula?.state?.keywordPlan ? "keywords" : "text"));
    setDisclosureDraft(missingFile ? null : source?.text ?? null);
    if (search) restoreSearch(search, q);
    setQueryDraft(q?.query ?? (search ? savedConditions(search) : null));
    setGrouped(q?.grouped);
    if (output) restoreAnalysis(output, r);
    const materials = (r ? taskFor("materials") ?? tasks.find(task => task.id === r.sourceId) : output ?? search)
      ?? (current.status === "active" && current.state?.directReport ? current : null);
    const ids: string[] = r?.ids ?? materials?.state?.selectedPatentIds ?? [];
    setMaterialTask(materials);
    setMaterialIds(ids);
    setSolutionEdit(r ? r.solution : reportSolution(materials ?? formula) || null);
    const savedPublications: Publication[] = materials?.state?.additionalPatents ?? [];
    const legacyNumbers = savedPublications.map(formatPatentPublicationNumber).join("，");
    const oldDraftMatches = !r?.publications && r?.numbers === legacyNumbers;
    setPublications(r?.publications ?? (!r || oldDraftMatches ? savedPublications : []));
    setNumbers(oldDraftMatches ? "" : r?.numbers ?? "");
    const data = materials?.pendingApproval?.kind === "document-selection" ? materials.pendingApproval.data : null;
    setUploadedReferences(r?.uploads ?? data?.uploadedReferences ?? materials?.state?.uploadedReferences ?? []);
    if (same && draft) setChosenTool(draft.tool);
    else if (!ready && current.status !== "active") setChosenTool(output ? "report" : search ? "search" : "formula");
  }

  // 只在收到新的报告快照时还原表单，编辑草稿不应重新应用历史记录。
  const applySnapshot = useEventCallback(() => {
    if (!report || applied === report) return;
    const history = restoring.current;
    restoring.current = null;
    setApplied(report);
    if (history) {
      restoreHistory(report, history);
      // 在后台任务完成前不要用缺少当前任务的历史快照覆盖已保存的草稿。
      if (report.status === "active") restoring.current = history;
      return;
    }
    if (report.status === "active") return;
    if (pending?.kind === "strategy") {
      setFormulaTask(report);
      if (!report.state?.keywordPlan && reportSolution(report))
        setSolutionEdit(current => current ?? reportSolution(report));
      setConfirmedFormula("");
      setFormulaEditor(readFormulaEditor(report));
      setFormulaView("editor");
      setChosenTool(report.state?.manualSearch && !report.state?.keywordPlan ? "search" : "formula");
    } else if (pending?.kind === "document-selection" && !report.state?.directReport) {
      restoreSearch(report);
      setQueryDraft(current => current ?? savedConditions(report));
      setChosenTool("search");
    } else if (reportPage(report) !== "materials") {
      restoreAnalysis(report);
      if (pending?.kind === "classification-review") {
        setMaterialTask(report);
        setMaterialIds(report.state?.selectedPatentIds ?? materialIds);
        setUploadedReferences(report.state?.uploadedReferences ?? uploadedReferences);
        setPublications(report.state?.additionalPatents ?? []);
        setNumbers("");
      }
      setChosenTool("report");
    }
  });
  useEffect(() => { applySnapshot(); }, [report, applySnapshot]);

  const selectConversation = async (conversationId: string) => {
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      if (analysis?.pendingApproval?.kind === "evaluation-input") {
        evaluationDraftSave.save(evaluation);
        if (!await evaluationDraftSave.flush()) throw new Error("评估草稿未保存，请检查连接后重试；当前填写内容已保留在页面中。");
      }
      if (!await workspaceSave.flush()) throw new Error("当前工作区未保存，请重试后再切换记录。");
      const response = await operation.request(
        `/api/agent/reports?conversationId=${encodeURIComponent(conversationId)}`,
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "读取报告任务失败");
      if (payload.workspace) {
        const recovered = recoverWorkspaceDraft(conversationId, payload.workspace.revision);
        if (recovered) payload.workspace = { ...payload.workspace, draft: recovered, recovered: true };
      }
      if (payload.workspace?.draft?.formula?.fileKey) {
        payload.workspace.file = await readDisclosureFile(payload.workspace.draft.formula.fileKey);
        runningOperation.controller.signal.throwIfAborted();
      }
      clearToolDrafts(payload.workspace ?? {});
      setActiveConversationId(conversationId);
      setReport(payload.report);
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "读取报告任务失败");
    } finally {
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const openRequestedReport = useEventCallback(() => {
    if (
      !active ||
      !requestedConversationId ||
      (requestedConversationId === activeConversationId && requestKey === 0)
    )
      return;
    void selectConversation(requestedConversationId).finally(() => setInitialLoading(false));
  });
  useEffect(() => { openRequestedReport(); }, [active, requestedConversationId, requestKey, openRequestedReport]);

  const chooseDisclosure = (candidate?: File) => {
    if (!candidate) return;
    const validationError = validateDisclosureUpload(candidate);
    if (validationError) {
      setError(validationError);
      return;
    }
    if (fileKey) void removeDisclosureFile(fileKey);
    setFileWarning("");
    setFileKey(undefined);
    setFile(candidate);
    setError("");
  };

  useEffect(() => {
    if (!activeConversationId || !file || fileKey) return;
    let expired = false;
    if (!globalThis.crypto?.randomUUID) {
      setFileWarning("当前浏览器无法缓存交底书，请保留原文件。");
      return;
    }
    const key = crypto.randomUUID();
    void saveDisclosureFile(key, file).then(() => {
      if (expired) void removeDisclosureFile(key);
      else setFileKey(key);
    }).catch(() => {
      if (!expired) setFileWarning("浏览器未能缓存原交底书，重新打开时可使用已提取的技术方案。");
    });
    return () => { expired = true; };
  }, [activeConversationId, file, fileKey]);

  const formulaSource = inputMode === "file" ? file : inputMode === "text" ? disclosureText.trim() : null;
  const solutionDraft = solutionEdit;
  const setSolutionDraft = (value: string) => {
    setSolutionEdit(value);
    setEditedFormulaId(formulaTask?.id);
  };
  const requestFormulaSource = async (source: File | string, solutionOnly = false) => {
    const form = new FormData();
    if (typeof source === "string") form.append("text", source);
    else form.append("file", source);
    form.append("reportMode", "feature-semantic");
    if (solutionOnly) form.append("solutionOnly", "true");
    const response = await operation.request("/api/agent/patent-search-strategy", {
      method: "POST", headers: { "x-report-mode": "feature-semantic" }, body: form,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || (solutionOnly ? "提取技术方案失败" : "生成检索式失败"));
    return data;
  };

  const createReport = async (manualSearch?: SearchStrategy) => {
    if (!manualSearch) {
      if (inputMode === "file" && !file) return setError("请先选择专利交底书。");
      if (inputMode === "text" && (disclosureText.trim().length < 20 || disclosureText.trim().length > 120000))
        return setError("请输入 20 至 120000 字的技术方案文本。");
      if (inputMode === "keywords") {
        const parsed = keywordInputSchema.safeParse(keywordText);
        if (!parsed.success) return setError(parsed.error.issues[0].message);
      }
    }
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      let preparedStrategy;
      if (manualSearch) {
        const linkPlan = confirmedFormula && !formulaTask?.legacy && !formulaEditor?.byKeyword && isFeatureSearchReady(featurePlan) && reportSolution(formulaTask);
        preparedStrategy = { manualSearch, technicalSolution: savedSolution || (manualSearch.exploration?.mode === "semantic" ? manualSearch.exploration.semanticText : undefined),
          ...(linkPlan ? { sourceTaskId: formulaTask?.id, featurePlan } : {}) };
      } else if (inputMode === "keywords") {
        setFormulaStage("keywords");
        preparedStrategy = { keywordInput: keywordText };
      } else {
        if (!formulaSource) return;
        setFormulaStage("prepare");
        preparedStrategy = await requestFormulaSource(formulaSource);
        setFormulaStage("save");
      }
      const response = await operation.request("/api/agent/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...preparedStrategy, conversationId: activeConversationId ?? undefined }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "创建报告任务失败");
      if (!manualSearch) {
        setParsedSource(formulaSource && preparedStrategy.disclosure?.technicalSolution
          ? { source: formulaSource, solution: preparedStrategy.disclosure.technicalSolution.trim() } : null);
      }
      setReport(payload.report);
      setActiveConversationId(payload.conversation.id);
      void loadConversations().catch(() => undefined);
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "创建报告任务失败");
    } finally {
      operation.finish(runningOperation);
      setFormulaStage(null);
      setBusy(false);
    }
  };

  const generateFeatureQueries = async (featureId?: string) => {
    if (!report || !featurePlan) return;
    const runningOperation = operation.begin();
    setBusy(true);
    setFormulaStage("queries");
    setError("");
    try {
      // 已有检索结果时仅更新编辑器草稿，不能把待选篇任务当成待确认的检索方案写回。
      const context = !report.legacy && pending?.kind === "strategy" && report.id === formulaTask?.id
        ? { action: "generate-feature-queries", reportId: report.id }
        : { action: "generate-formula-feature-queries", disclosure: formulaEditor?.disclosure };
      const response = await operation.request("/api/agent/patent-search-strategy", {
        method: "POST", headers: { "Content-Type": "application/json", "x-report-mode": "feature-semantic" },
        body: JSON.stringify({ ...context, retrievalPlan: featurePlan, featureId }),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (payload.code === "REPORT_STATE_CHANGED" && payload.report) setReport(payload.report);
        throw new Error(payload.error || "检索条件生成失败");
      }
      setFeaturePlan(payload.retrievalPlan);
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "检索条件生成失败");
    } finally {
      operation.finish(runningOperation);
      setFormulaStage(null);
      setBusy(false);
    }
  };

  const resume = async (
    kind: NonNullable<ReportTask["pendingApproval"]>["kind"],
    decision: "approve" | "cancel",
    data?: unknown,
  ) => {
    const target = kind === "strategy" ? report : kind === "document-selection" ? materialTask : analysis;
    if (!target) return;
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      if (kind === "evaluation-input") {
        // 等待草稿写入完成，避免任务已经进入下一步时自动保存返回冲突。
        await evaluationDraftSave.flush();
        runningOperation.controller.signal.throwIfAborted();
      }
      const response = await operation.request(`/api/agent/reports/${target.id}/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, decision, data,
          regenerate: target.pendingApproval?.kind !== kind || (kind === "document-selection" && analysis) ? true : undefined,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "报告流程执行失败");
      // 最终确认在后台保存编辑后的结论。只为这次点击的报告安排一次下载。
      if (kind === "final-report" && decision === "approve") {
        downloadAfterApproval.current = target.id;
      }
      setReport(payload.report);
      void loadConversations().catch(() => undefined);
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "报告流程执行失败");
    } finally {
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const readSolution = async (source: File | string, fromFormula = false) => {
    const problem = typeof source === "string" ? null : validateDisclosureUpload(source);
    if (problem) return setError(problem);
    const runningOperation = operation.begin();
    setBusy(true);
    setMaterialStatus(fromFormula ? "正在提取待比对的技术方案…" : "正在读取技术方案…");
    setError("");
    try {
      if (fromFormula) {
        const data = await requestFormulaSource(source, true);
        runningOperation.controller.signal.throwIfAborted();
        setParsedSource({ source, solution: data.technicalSolution });
        setSolutionEdit(data.technicalSolution);
        return;
      }
      const form = new FormData();
      form.append("file", source);
      form.append("role", "solution");
      const response = await operation.request("/api/agent/reports/materials", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "读取技术方案失败");
      setSolutionDraft(data.technicalSolution);
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "读取技术方案失败");
    } finally {
      operation.finish(runningOperation);
      setMaterialStatus("");
      setBusy(false);
    }
  };

  const addPublications = async (values: string[]) => {
    const runningOperation = operation.begin();
    setBusy(true);
    setMaterialStatus("正在核对公开号并读取专利信息…");
    setError("");
    try {
      const response = await operation.request("/api/agent/reports/materials/lookup", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ numbers: values }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "公开号核对失败");
      const added: Publication[] = payload.publications;
      if (added.length !== values.length) throw new Error("未找到全部文献，请核对公开号");
      checkDuplicates(added);
      setPublications(current => [...current, ...added]);
      setNumbers("");
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "公开号核对失败");
    } finally {
      setMaterialStatus("");
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  function checkDuplicates(added: Publication[]) {
    const seen = new Set([...selected, ...publications, ...uploadedReferences]
      .map(item => patentNumberForAnalysis(item.docNumber || "", "kind" in item ? item.kind : undefined)));
    for (const item of added) {
      const number = patentNumberForAnalysis(item.docNumber, item.kind);
      if (!number) continue;
      if (seen.has(number)) throw new Error(`${number} 已在对比文献中，请勿重复添加`);
      seen.add(number);
    }
  }

  const uploadPatentReferences = async (files: File[]) => {
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      setMaterialStatus("正在读取对比文献…");
      const parsed: UploadedReference[] = [];
      for (const file of files) {
        const issue = referenceHeaderIssue(file.name, new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
        if (issue) throw new Error(`${file.name}：${issue}`);
      }
      for (const file of files) {
        const formData = new FormData();
        formData.append("file", file);
        const response = await operation.request("/api/agent/reports/materials", { method: "POST", body: formData });
        const payload = await response.json();
        if (!response.ok)
          throw new Error(payload.error || `无法解析 ${file.name}`);
        parsed.push(payload.reference);
      }
      checkDuplicates(parsed);
      setUploadedReferences((items) => [...items, ...parsed]);
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "上传专利文献失败");
    } finally {
      setMaterialStatus("");
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  // 浏览以前的页面不调用 /back，也不撤销已经完成的工作流。
  const openReportView = (view: ReportView) => {
    setError("");
    setReportView(view);
  };

  const reanalyzeReferences = async () => {
    if (!analysis) return;
    const runningOperation = operation.begin();
    setBusy(true);
    setMaterialStatus("正在重新核对文献，完成后更新比对结果。");
    setError("");
    try {
      const response = await operation.request(
        `/api/agent/reports/${analysis.id}/references/analyze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ uploadedReferences }),
        },
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "重新分析文献失败");
      setReport(payload.report);
      await loadConversations();
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "重新分析文献失败");
    } finally {
      setMaterialStatus("");
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const deleteHistoryConversation = async (conversationId: string) => {
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      const response = await operation.request(
        `/api/agent/conversations/${conversationId}`,
        { method: "DELETE" },
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "删除对话失败");
      if (conversationId === activeConversationId) {
        if (fileKey) void removeDisclosureFile(fileKey);
        clearToolDrafts();
        setReport(null);
        setActiveConversationId(null);
      }
      await loadConversations();
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "删除对话失败");
    } finally {
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const renameHistoryConversation = async (
    conversationId: string,
    title: string,
  ) => {
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      const response = await operation.request(
        `/api/agent/conversations/${conversationId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        },
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "重命名失败");
      setConversations((current) =>
        current.map((item) =>
          item.id === conversationId ? { ...item, title: payload.title } : item,
        ),
      );
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      const error = cause instanceof Error ? cause : new Error("重命名失败");
      setError(error.message);
      throw error;
    } finally {
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const exportReport = async () => {
    if (analysis?.status !== "completed") return;
    const runningOperation = operation.begin();
    setBusy(true);
    setMaterialStatus("正在下载 Word 文件…");
    setError("");
    try {
      const response = await operation.request(`/api/agent/reports/${analysis.id}/export`, {
        method: "POST",
      });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.error || "报告导出失败");
      }
      const blob = await response.blob();
      runningOperation.controller.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${analysis.state?.evaluationConfirmation?.proposalName || analysis.state?.disclosure?.inventionName || "专利检索报告"}.docx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      if (isOperationAbort(cause)) return;
      setError(cause instanceof Error ? cause.message : "报告导出失败");
    } finally {
      operation.finish(runningOperation);
      setMaterialStatus("");
      setBusy(false);
    }
  };

  const downloadApprovedReport = useEventCallback(exportReport);
  useEffect(() => {
    const id = downloadAfterApproval.current;
    if (!id) return;
    if (!active || report?.id !== id) {
      downloadAfterApproval.current = null;
      return;
    }
    if (busy || report.status === "active") return;
    if (report.status === "completed" && analysis !== report) return;
    downloadAfterApproval.current = null;
    if (report.status === "completed") void downloadApprovedReport();
  }, [active, report, analysis, busy, downloadApprovedReport]);

  const { flush, reset, schedule } = workspaceSave;
  const pollReport = operation.request;
  useEffect(() => {
    if (!active) void flush();
  }, [active, flush]);
  useEffect(() => {
    if (!active || busy || report?.status !== "active" || !activeConversationId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await pollReport(`/api/agent/reports?conversationId=${encodeURIComponent(activeConversationId)}`, {
          signal: controller.signal,
          headers: {
            "x-report-poll": "1", "x-report-task": report.id,
            ...(restoring.current ? { "x-report-history": "1" } : {}),
          },
        });
        const data = await response.json();
        if (savingFormula && !controller.signal.aborted) {
          setError(response.ok ? "" : data.error || "暂时无法读取检索式进度，正在重试…");
        }
        if (response.ok && !controller.signal.aborted && data.report?.status === "active" && !data.report.pendingApproval) {
          setReport(data.report);
        }
        if (response.ok && !controller.signal.aborted && (data.report?.status !== "active" || data.report?.pendingApproval)) {
          if (restoring.current && data.workspace) {
            const history = { ...data.workspace, file: restoring.current.file };
            reset(history.revision ?? 0, history.draft);
            restoring.current = history;
          }
          setReport(data.report);
          if (data.report?.errorMessage) setError(data.report.errorMessage);
          return;
        }
      } catch {
        if (savingFormula && !controller.signal.aborted) setError("暂时无法读取检索式进度，正在重试…");
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 2000);
    };
    timer = setTimeout(refresh, 1000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, busy, report?.status, report?.id, activeConversationId, savingFormula, pollReport, reset]);
  const resetToUpload = async (next?: ReportTool) => {
    if (!await workspaceSave.flush()) return;
    clearToolDrafts();
    if (next) setChosenTool(next);
    setReport(null);
    setActiveConversationId(null);
    setError("");
  };
  const isLegacyIncompleteTask =
    report?.status === "active" &&
    report.currentStage === "initializing" &&
    !report.state &&
    !pending;
  const referencesChanged =
    JSON.stringify(uploadedReferences.map((item) => [item.id, item.pubDate || ""])) !==
    JSON.stringify((analysis?.state?.uploadedReferences || []).map((item: UploadedReference) => [item.id, item.pubDate || ""]));
  const reviewTargets = withManualScopes(state ?? {}, manualScopes);
  const targetAnalyses = reviewTargets?.outputs;
  const needsConfirmation = needsSchemeConfirmation({ agentTargetClassifications: reviewTargets,
    classifications: state?.classifications, classificationV2: state?.classificationV2 });
  const hasManualScopes = targetAnalyses?.some(output => output.manualScope);
  const targetAnalysisRows = targetAnalyses?.flatMap(output => output.results) || [];
  const hasTargetAnalysisResults = targetAnalysisRows.length > 0;
  const retryableAnalyses = hasRetryableAnalyses(
    classifications, targetAnalysisRows, needsConfirmation,
  );
  const evaluationReady = reportEvaluationFactsSchema.safeParse(evaluation).success;
  const stage = pending?.kind ||
    (report?.currentStage === "returning" ? report.state?.returnTo :
    (report?.currentStage || "").startsWith("classification:") ? "classify-report-documents" : report?.currentStage) || "strategy";
  const analysisInProgress = report?.status === "active" && report.currentStage !== "returning" && ["document-selection", "select-report-documents", "classify-report-documents"].includes(stage);
  const currentStep =
    report?.status === "completed" ||
    ["classification-review", "classify-report-documents", "review-report-classifications",
      "evaluation-input", "prepare-report-evaluation", "collect-report-evaluation-input",
      "evaluate-report-proposal", "generate-report-conclusion", "final-report", "confirm-final-report"].includes(stage) ||
    (report?.status === "active" && report.currentStage !== "returning" && ["document-selection", "select-report-documents"].includes(stage))
      ? 2
      : ["document-selection", "search-report-patents", "screen-report-candidates"].includes(stage) ||
        (report?.status === "active" && report.currentStage !== "returning" && stage === "strategy")
        ? 1 : 0;
  const manualSearch = pending?.kind === "strategy" && !report?.state?.keywordPlan ? report?.state?.manualSearch : undefined;
  const isSelection = !!materialTask;
  const hasSearchResults = !!searchTask;
  const showResults = hasSearchResults && searchView === "results";
  const hasFormulaEditor = !!formulaEditor;
  const showFormulaEditor = hasFormulaEditor && formulaView === "editor";
  const openFormulaView = (view: "source" | "editor") => {
    setError("");
    if (view === "source" && formulaEditor?.byKeyword) setInputMode("keywords");
    setFormulaView(view);
  };
  const openSearchView = (view: "conditions" | "results") => {
    setError("");
    setSearchView(view);
  };
  const tool: ReportTool = chosenTool ?? (!report ? landingTool : currentStep === 2 || report.state?.directReport ? "report" :
    currentStep === 1 || manualSearch ? "search" : "formula");
  const locked = busy || initialLoading || report?.status === "active";
  const editing = !initialLoading && report?.status !== "active" && (!report || report === applied);
  // 提交和轮询只锁定操作。当前页继续显示上一次的结果和本地修改，收到新结果后再换页。
  const controlsDisabled = locked || !editing;
  const reportOpen = tool === "report" && !initialLoading;
  const preparing = reportView === "materials";
  const previewOpen = reportOpen && reportView === "preview";
  // 保存结论与准备下载期间仍展示同一份预览，不因后台状态变化重置滚动位置。
  const scrollStage = previewOpen ? "preview" : `${report?.status}/${pending?.kind}`;
  useEffect(() => {
    if (active) scrollRef.current?.scrollTo({ top: 0 });
  }, [active, report?.id, scrollStage, featurePlan?.preparationStage, chosenTool, searchView, formulaView, reportView, progressStage]);
  const chooseTool = (next: ReportTool) => {
    if (locked) return;
    setError("");
    setChosenTool(next);
    if (next === "search" && formulaTask)
      setQueryDraft(current => current ?? savedConditions(searchTask ?? formulaTask));
    if (next === "report" && preparing && !solution && solutionDraft === null && formulaSource &&
        (typeof formulaSource !== "string" || formulaSource.length >= 20)) {
      void readSolution(formulaSource, true);
    }
  };
  const selected = candidates(materialTask).filter(item => materialIds.includes(item.id));
  const openRound = async (id: string, edit: boolean) => {
    const running = operation.begin();
    setBusy(true);
    setError("");
    try {
      const response = await operation.request("/api/agent/reports/" + id, { method: "GET" });
      const { report: task } = await response.json();
      if (!response.ok || !task || task.conversationId !== activeConversationId) throw new Error("检索记录已过期");
      if (!edit && searchTask?.id !== id) restoreSearch(task);
      setQueryDraft(savedConditions(task));
      setGrouped(false);
      setSearchView(edit ? "conditions" : "results");
    } catch (cause) {
      if (!isOperationAbort(cause)) setError("无法读取本轮检索，请稍后重试。");
    } finally {
      operation.finish(running);
      setBusy(false);
    }
  };
  const updateSelection = (ids: string[], item?: SearchReference) => {
    setPicked(previous => {
      const next = previous.filter(value => ids.includes(value.id));
      if (item && ids.includes(item.id) && !next.some(value => item.id === value.id)) next.push(asReference(item));
      return next;
    });
    setSelection(ids);
    if (searchTask) saveSelection(searchTask.workflowRunId, ids);
  };
  const bringToReport = () => {
    if (selection.length) {
      const first = new Set(selectionItems.map(item => item.id));
      const extra = picked.filter(item => selection.includes(item.id) && !first.has(item.id));
      // 跨页和跨轮次的文献按公开号提交，服务端从库中重新核验，草稿不能充当报告证据。
      const fromSearch = new Set([...selectionItems.filter(item => selection.includes(item.id)), ...extra]
        .map(item => patentNumberForAnalysis(item.docNumber, item.kind)));
      const keep = publications.filter(item => !item.fromSearch && !fromSearch.has(patentNumberForAnalysis(item.docNumber, item.kind)));
      setPublications([...keep, ...extra.map(item => ({ ...item, fromSearch: true }))]);
      setMaterialTask(searchTask);
      setMaterialIds(selection.filter(id => first.has(id)));
      const source = reportSolution(searchTask);
      if (source && (solutionEdit === null || (materialTask?.id !== searchTask?.id &&
          (searchTask?.state?.retrievalPlan || !searchTask?.state?.manualSearch)))) setSolutionEdit(source);
    }
    setReportView("materials");
    chooseTool("report");
  };
  const originalFormula = confirmedFormula || formulaEditor?.initialFormula || "";
  const savedQuery = savedConditions(searchTask ?? formulaTask ?? report);
  const previewMatches = strategy && !featurePlan &&
    formulaPreview.inputKey === reportFormulaInputKey(strategy.keywords || [], strategy.ipcCodes || [], strategy.keywordGroups);
  const previewReady = previewMatches && formulaPreview.ready;
  const confirmFormula = (formula: string, formulaLabels?: SearchStrategy["formulaLabels"]) => {
    setConfirmedFormula(formula);
    const source = formulaEditor?.byKeyword ? "" : formulaEditor?.disclosure?.technicalSolution?.trim()
      || formulaTask?.state?.disclosure?.technicalSolution?.trim() || originalSource;
    setQueryDraft(current => ({ ...(current ?? savedQuery), formula, formulaLabels, docNumber: undefined,
      exploration: formulaLabels || source ? featureExploration(formulaLabels, source) : undefined }));
    setGrouped(false);
    setSearchView("conditions");
    chooseTool("search");
  };
  const sourceBlocks = formulaEditor?.disclosure?.sourceBlocks || featurePlan?.targetStructure?.sourceBlocks;
  const originalSource = (typeof parsedSource?.source === "string" ? parsedSource.source : "") ||
    sourceBlocks?.map(block => block.text).join("\n\n") || formulaTask?.state?.disclosure?.technicalSolution || "";
  const extractedSolution = reportSolution(materialTask ?? searchTask ?? formulaTask) ||
    (parsedSource?.source === formulaSource ? parsedSource.solution : "");
  const solution = solutionDraft ?? extractedSolution;
  // 保留空草稿。仅当方案与本轮选篇时的原文一致时才复用已确认的技术特征。
  const fixedSolution = !!(!materialTask?.legacy && (selected.length || publications.some(item => item.fromSearch)) &&
    materialTask?.state?.retrievalPlan && extractedSolution && solution.trim() === extractedSolution);
  // 区分修改本次带入的原文和生成检索式之前就有的独立草稿。
  const latestSolution = reportSolution(formulaTask);
  const resetSolution = extractedSolution && solution !== extractedSolution &&
    (materialTask || !latestSolution || !solution || editedFormulaId === formulaTask?.id)
    ? () => setSolutionEdit(extractedSolution) : undefined;
  // 修改分类后必须重新确认比对，避免翻页直接下载尚未更新的旧报告。
  const reviewChanged = manualScopes.length > 0 || classifications.some(item => {
    const saved = state?.classifications?.find(row => row.patent.id === item.patent.id);
    return saved && saved.classification.category !== item.classification.category;
  }) || targetCategoryEdits.some(edit => {
    const scope = targetAnalyses?.find(output => output.targetId === edit.targetId);
    const saved = scope?.results.find(item => item.documentId === edit.documentId);
    return saved && saved.classification.category !== edit.category;
  });
  const latestPage = reportPage(analysis);
  const completed = analysis?.status === "completed";
  const hasEvaluation = latestPage === "preview" || latestPage === "evaluation";
  const priorReport = analysis && state && (
    (formulaTask && reportSolution(formulaTask) && reportSolution(formulaTask) !== reportSolution(analysis)) ||
    (searchTask && searchTask.id !== analysis.id && (searchTask.state?.generatedFormula !== state.generatedFormula ||
      candidates(searchTask).some((item, index) => item.id !== state.searchResult?.items[index]?.id))) ||
    solution.trim() !== reportSolution(analysis) || referencesChanged ||
    !!numbers.trim() || publications.map(formatPatentPublicationNumber).join("，") !== (state.additionalPatents?.map(formatPatentPublicationNumber).join("，") ?? "") ||
    JSON.stringify(selected.map(item => item.id)) !== JSON.stringify(candidates(analysis)
      .filter(item => state.selectedPatentIds?.includes(item.id)).map(item => item.id))
  );

  useEffect(() => {
    if (!activeConversationId || !report || report !== applied || restoring.current || busy || !active) return;
    schedule(activeConversationId, {
      tool, checkpoint: checkpoint(report),
      formula: {
        id: formulaTask?.id ?? null, view: formulaView, mode: inputMode, text: disclosureDraft, fileKey,
        keywords: keywordText, strategy, plan: featurePlan ?? undefined, confirmed: confirmedFormula,
        preview: previewMatches && (formulaPreview.ready || formulaPreview.edited) ? formulaPreview.formula : undefined,
        previewMode: previewMatches ? formulaPreview.mode : undefined,
      },
      search: { id: searchTask?.id ?? null, view: searchView, grouped, query: queryDraft, selection, picked, favorites, ...resultView },
      report: {
        id: analysis?.id ?? null, checkpoint: analysis ? checkpoint(analysis) : undefined, view: reportView,
        sourceId: materialTask?.id ?? null, ids: materialIds,
        solution: solutionEdit, numbers, publications, uploads: uploadedReferences,
        categories: classifications.map(item => ({ id: item.patent.id, category: item.classification.category })),
        targetEdits: targetCategoryEdits, manualScopes, evaluation, conclusion,
      },
    });
  }, [activeConversationId, report, applied, busy, active, tool, formulaTask, formulaView, inputMode, disclosureDraft, fileKey, keywordText,
    strategy, featurePlan, confirmedFormula, formulaPreview, previewMatches, schedule, searchTask, searchView, grouped, queryDraft, selection, picked, favorites, resultView,
    analysis, reportView, materialTask, materialIds, solutionEdit, numbers, publications, uploadedReferences, classifications, targetCategoryEdits, manualScopes, evaluation, conclusion]);

  // 每次检索独立保存。切换分组、选择子集或添加筛选条件均不改变检索方式。
  const submitSearch = (query: SearchStrategy) => createReport(query);
  const submitMaterials = async (additional: string[]) => {
    if (isSelection && !materialTask?.legacy && (selected.length || materialTask?.state?.directReport || (materialTask?.state?.manualSearch?.exploration && additional.length))) {
      return resume("document-selection", "approve", {
        selectedPatentIds: selected.map(item => item.id), uploadedReferences, publicationNumbers: additional,
        technicalSolution: fixedSolution ? undefined : solution.trim(),
      });
    }
    // 旧独立检索没有工作流任务。提交时用公开号重新核验，不能让旧快照充当可信证据。
    const publicationNumbers = materialTask?.legacy
      ? [...selected.map(formatPatentPublicationNumber), ...additional] : additional;
    const runningOperation = operation.begin();
    setBusy(true);
    setError("");
    try {
      const response = await operation.request("/api/agent/reports/direct", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: activeConversationId ?? undefined, technicalSolution: solution.trim(), publicationNumbers, uploadedReferences }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "报告创建失败");
      setActiveConversationId(payload.conversation.id);
      setReport(payload.report);
      void loadConversations().catch(() => undefined);
    } catch (cause) {
      if (!isOperationAbort(cause)) setError(cause instanceof Error ? cause.message : "报告创建失败");
    } finally {
      operation.finish(runningOperation);
      setBusy(false);
    }
  };

  const loadingMessage = materialStatus || (initialLoading && !report ? "正在恢复历史记录…" :
    analysisInProgress ? "正在比对已选文献，完成后可核对分类和差异。" :
    report?.status === "active" ? (report.currentStage === "returning" ? "正在恢复上一步…" : `正在${stageName(report.currentStage)}…`) :
    tool === "formula" ? "正在读取检索式…" : tool === "search" ? "正在处理检索条件…" :
    reportView === "review" ? "正在准备提案评估…" :
    reportView === "evaluation" ? "正在生成报告预览…" : reportView === "preview" ? "正在准备 Word 文件…" : "正在处理报告材料…");
  const loading = progressStage ? <FormulaProgress stage={progressStage} /> :
    locked && !isLegacyIncompleteTask ? <AlertMessage loading aria-label={loadingMessage} className="mt-3">{loadingMessage}</AlertMessage> : null;
  const stepNavigation = active && !initialLoading && (tool === "formula" ? (
    <ReportStepNavigation pages={formulaViews} current={showFormulaEditor ? "editor" : "source"}
      latest={hasFormulaEditor ? "editor" : "source"} disabled={controlsDisabled} onChange={openFormulaView} />
  ) : tool === "search" ? (
    <ReportStepNavigation pages={searchViews} current={showResults ? "results" : "conditions"}
      latest={hasSearchResults ? "results" : "conditions"} disabled={controlsDisabled} onChange={openSearchView} />
  ) : (
    <ReportStepNavigation pages={reportViews} current={reportView} latest={reviewChanged ? "review" : latestPage}
      disabled={controlsDisabled} onChange={openReportView} />
  ));

  return (
    <main
      className={`flex min-h-0 min-w-0 ${embedded ? "h-full" : "h-dvh bg-muted/30"}`}
      data-report-workbench
    >
      {!embedded && (
        <ChatSidebar
          conversations={conversations}
          activeConversationId={activeConversationId}
          onNewTask={task => {
            if (task === "qa" || task === "analysis" || task === "disclosure") {
              router.push({ qa: "/qa", analysis: "/patent-parse", disclosure: "/disclosure" }[task]);
              return;
            }
            void resetToUpload(task);
          }}
          reportBusy={locked}
          onSelectConversation={selectConversation}
          onDeleteConversation={deleteHistoryConversation}
          onRenameConversation={renameHistoryConversation}
          mode="report"
        />
      )}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <a href="#report-tool-panel" className="sr-only focus:not-sr-only focus:p-2">跳到当前工具</a>
        <WorkspaceTitleBar title="专利检索报告" />
        <div className="grid shrink-0 grid-cols-1 items-center">
          <div className="report-canvas col-start-1 sm:row-start-1">
            <ReportTools value={tool} onChange={chooseTool} locked={locked} />
          </div>
          {embedded && onExit && (
            <div className="col-start-1 row-start-1 mr-4 justify-self-end sm:mr-7">
              <WorkspaceBackButton title="专利检索报告" onBack={onExit} disabled={busy || savingFormula} />
            </div>
          )}
        </div>
        <ReportLoadingContext.Provider value={loading}>
          <ReportToolPanel value={tool} navigation={stepNavigation} scrollRef={scrollRef}>
            {editing && tool === "report" && !preparing && priorReport && !(reportView === "review" && referencesChanged) && (
              <AlertMessage tone="info">当前报告仍使用上次提交的材料。请在「报告材料」重新比对以更新。</AlertMessage>
            )}
            {tool === "formula" && formulaTask?.legacy && !reportSolution(formulaTask) && !showFormulaEditor && (
              <AlertMessage tone="info">此记录仅保留检索式，点击上方「检索式」可继续编辑。</AlertMessage>
            )}
            {fileWarning && tool === "formula" && <AlertMessage tone="warning">{fileWarning}</AlertMessage>}
            {workspaceSave.error && <AlertMessage tone="error">
              {workspaceSave.error} <Button variant="outline" size="sm" onClick={() => void workspaceSave.flush()}>重试保存</Button>
            </AlertMessage>}
            {error && report?.status !== "failed" && (
              <AlertMessage tone="error">{error}</AlertMessage>
            )}
            {tool === "formula" && pending?.kind === "strategy" && (report?.state?.disclosure?.parseWarnings?.length || strategy?.warnings?.length) ? (
              <AlertMessage tone="warning" aria-label="待核查事项" heading="部分处理未完成，请核查以下事项">
                <p>已保留现有结果。</p>
                <ul className="list-disc space-y-1 pl-5">
                  {[...new Set<string>([...(report?.state?.disclosure?.parseWarnings || []), ...(strategy?.warnings || [])])].map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              </AlertMessage>
            ) : null}
            {initialLoading && !report && (
              <header className="space-y-2">
                <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">专利检索报告</h2>
                <p className="text-sm leading-6 text-muted-foreground">继续上次的检索和报告工作。</p>
                {loading}
              </header>
            )}
            {!initialLoading && (editing || locked) && <>
              {tool === "formula" && !showFormulaEditor && <div className="report-input space-y-6">
                <ReportSearchStart mode={inputMode} onModeChange={setInputMode}
                  keywordText={keywordText} onKeywordChange={setKeywordText}
                  text={disclosureText} onTextChange={setDisclosureDraft} file={file}
                  onFileChange={next => {
                    if (next) chooseDisclosure(next);
                    else {
                      if (fileKey) void removeDisclosureFile(fileKey);
                      setFileKey(undefined);
                      setFile(null);
                      setFileWarning("");
                      setError("");
                    }
                  }}
                  busy={locked} onError={setError} onSubmit={() => void createReport()} />
              </div>}
              {tool === "search" && !showResults && <div className="report-input">
                <PatentQueryForm key={searchTask?.workflowRunId || "draft"} grouped={grouped} onGrouped={setGrouped} draft={queryDraft ?? savedQuery}
                  onChange={setQueryDraft} incoming={!!incomingSolution} originalFormula={originalFormula || (incomingSolution && initialSearch?.formula) || ""} busy={locked} onError={setError}
                  onSubmit={submitSearch} />
              </div>}
            </>}
            {reportOpen && preparing && <div className="report-input">
              <ReportMaterials solution={solution} reusePlan={fixedSolution} onSolution={setSolutionDraft} onResetSolution={resetSolution}
                fromFormula={!!extractedSolution && (fixedSolution || solutionDraft === null || solution === extractedSolution)}
                extracting={materialStatus.includes("技术方案") && busy && !solution}
                onReadFile={readSolution} selected={selected} onRemove={id => setMaterialIds(materialIds.filter(value => value !== id))}
                onUseSolution={!fixedSolution && latestSolution && solution !== latestSolution &&
                  (!resetSolution || extractedSolution !== latestSolution)
                  ? () => setSolutionEdit(latestSolution) : undefined}
                busy={controlsDisabled} uploads={uploadedReferences} onUploads={setUploadedReferences}
                publications={publications} onAddNumbers={addPublications} onRemoveNumber={index => setPublications(items => items.filter((_, i) => i !== index))}
                onUpload={uploadPatentReferences} numbers={numbers} onNumbers={setNumbers} onSubmit={submitMaterials} />
            </div>}

            {report?.status === "cancelled" && (
              <AlertMessage>
                <p>本次报告已取消</p>
                <Button type="button" onClick={() => void resetToUpload()}>
                  新建检索报告
                </Button>
              </AlertMessage>
            )}

            {report?.status === "failed" && (
              <AlertMessage tone="error">
                <p>
                  失败原因：{report.errorMessage || "报告工作流执行失败"}
                </p>
                <Button variant="outline" onClick={() => void resetToUpload()}>
                  重新开始
                </Button>
              </AlertMessage>
            )}

            {isLegacyIncompleteTask && (
              <AlertMessage tone="warning" heading="该历史任务无法继续">
                <p>该历史任务缺少继续处理所需的数据。请重新上传交底书，开始新的报告。</p>
                <Button onClick={() => void resetToUpload()}>
                  <RotateCcw className="mr-2 h-4 w-4" />
                  重新上传交底书
                </Button>
              </AlertMessage>
            )}

            {report?.status === "awaiting_approval" && !pending && (
              <AlertMessage tone="error">
                <p>该报告缺少待确认数据，暂时无法恢复。</p>
                <Button variant="outline" onClick={() => void resetToUpload()}>
                  重新上传交底书
                </Button>
              </AlertMessage>
            )}

            {formulaEditor && strategy && (
              <Card className="formula-editor" hidden={tool !== "formula" || !showFormulaEditor} key={formulaEditor.id}>
                <CardHeader>
                  <div><h2 className="text-2xl font-semibold tracking-tight">检索式</h2></div>
                  {tool === "formula" && showFormulaEditor && (loading || (previewLoading &&
                    <AlertMessage loading>正在生成检索式…</AlertMessage>))}
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <Label htmlFor="report-search-topic">检索主题</Label>
                    <Input
                      id="report-search-topic" className="min-w-0 bg-card text-sm max-[360px]:px-1.5 sm:flex-1" maxLength={300}
                      disabled={busy}
                      value={strategy.topic || ""}
                      onChange={(e) => updateStrategy({ topic: e.target.value })}
                      onBlur={(e) => {
                        const topic = normalizeInventionName(e.currentTarget.value);
                        if (topic !== strategy.topic) updateStrategy({ topic });
                      }}
                    />
                  </div>
                  {featurePlan ? featurePlan.preparationStage !== "features" && (
                    <ReportFeatureSearchEditor sourceText={originalSource} plan={featurePlan} onChange={setFeaturePlan}
                      onRetryKeywords={generateFeatureQueries} disabled={busy} stage="queries"
                      onGenerate={chooseFeatures ? confirmFormula : undefined} submitDisabled={!strategy.topic?.trim()}
                      groupAction={chooseFeatures && featurePlan.routes.length === 1 && singleRouteCombinations(featurePlan.routes[0]) &&
                        <ReportFormulaPicker plan={featurePlan} formula="" disabled={busy || !strategy.topic?.trim()}
                          triggerLabel="按词组组合" onConfirm={confirmFormula} />} />
                  ) : <>
                  <SearchTermsEditor
                    ipcCodes={strategy.ipcCodes || []}
                    ipcDescriptions={formulaEditor.ipcDescriptions || {}}
                    keywords={strategy.keywords || []}
                    keywordGroups={strategy.keywordGroups}
                    disabled={busy}
                    onIpcCodesChange={(ipcCodes) => updateStrategy({ ipcCodes })}
                    onKeywordsChange={(keywords, keywordGroups) => updateStrategy({ keywords, keywordGroups })}
                    onError={setError}
                  />
                  <ReportFormulaPreview
                    disabled={busy}
                    keywords={strategy.keywords || []}
                    ipcCodes={strategy.ipcCodes || []}
                    initialFormula={formulaEditor.initialFormula} savedPreview={formulaEditor.savedPreview}
                    keywordGroups={strategy.keywordGroups}
                    onChange={setFormulaPreview} onLoadingChange={setPreviewLoading}
                  />
                  </>}
                  {!chooseFeatures && <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 border-t bg-background py-3">
                    {featurePlan?.preparationStage === "features" ? (
                      <Button aria-busy={busy} disabled={busy || !featurePlan.targetStructure} onClick={() => void generateFeatureQueries()}>
                        {busy ? "正在生成候选检索式…" : "生成候选检索式"}
                      </Button>
                    ) : (
                      <ReportFormulaPicker plan={featurePlan} formula={previewReady ? formulaPreview.formula : ""}
                        disabled={busy || !strategy.topic?.trim() || !!featurePlan?.routes.some(route => route.formulaMode === "manual" && !route.formula)}
                        onConfirm={confirmFormula} />
                    )}
                  </div>}
                </CardContent>
              </Card>
            )}

            {hasSearchResults && (
              <div className="report-search-results" hidden={tool !== "search" || !showResults}>
                <ReportPatentSelection
                  key={searchTask.workflowRunId}
                  items={selectionItems} view={resultView} onView={setResultView}
                  state={searchTask.state ?? {}}
                  conversationId={searchTask.conversationId}
                  ids={selection} onSelection={updateSelection} picked={picked}
                  taskId={searchTask.legacy ? undefined : searchTask.id} onRound={openRound}
                  favorites={favorites}
                  onFavorite={item => setFavorites(previous => previous.some(ref => ref.id === item.id)
                    ? previous.filter(ref => ref.id !== item.id) : [...previous, asReference(item)])}
                  onSimilar={item => {
                    setQueryDraft({ ...newSearchDraft(), exploration: {
                      ...initialExploration([item.title, item.abstract].filter(Boolean).join("\n")), mode: "semantic",
                    } });
                    setGrouped(false);
                    openSearchView("conditions");
                  }}
                  busy={locked}
                  onContinue={bringToReport}
                />
              </div>
            )}


            {reportOpen && analysis && reportView === "review" && (
              <>
                <ReportPageHeader view="review">
                  核对已选文献的相同点、不同点和类别，确认后继续评估提案。
                </ReportPageHeader>
                <Card>
                  <CardContent className="space-y-4">
                    {retryableAnalyses && !reviewChanged && !hasManualScopes && !referencesChanged && !analysis?.state?.classificationV2 && (
                        <Button type="button" variant="outline" disabled={controlsDisabled} onClick={() => void reanalyzeReferences()}>
                          重新核对待复核文献
                        </Button>
                      )}
                    {referencesChanged && <AlertMessage tone="warning">文献已变更，请返回「报告材料」重新比对。</AlertMessage>}
                    {excludedReferences.length > 0 ? (
                      <ReportWarnings label={classifications.length ? "未纳入报告的文献" : "全部文献均未纳入报告"}
                        messages={excludedReferences.map(item => `《${item.title}》${formatClassificationExplanation(item.reason)}`)} />
                    ) : classifications.length === 0 && (
                      <AlertMessage tone="warning">继续评估将生成不含对比文献的报告。</AlertMessage>
                    )}
                    {!state?.directReport && <ReportSearchGuidance plan={state?.retrievalPlan} warnings={state?.retrievalWarnings} />}
                    <ReportWarnings label="权利要求解析异常" messages={state?.claimParseIssues} />
                    {analysis?.state?.classificationV2 && !hasManualScopes && <AlertMessage tone="warning">
                      <p>此记录来自旧版比对流程，可人工复核或重新比对。</p>
                      <Button type="button" variant="outline" disabled={controlsDisabled} onClick={() => void reanalyzeReferences()}>使用智能体重新核对</Button>
                    </AlertMessage>}
                    {state && classifications.length > 0 && (needsConfirmation || hasManualScopes) && (
                      <ManualSchemeConfirmation state={state} targets={reviewTargets}
                        open={confirmingScheme} setOpen={setConfirmingScheme}
                        disabled={controlsDisabled || referencesChanged || manualScopes.length >= 16}
                        onConfirm={scope => setManualScopes(current => [...current, scope])} />
                    )}
                    {reviewTargets && <div className="space-y-4" aria-label="逐方案文献比对结果">
                      {applyTargetCategoryEdits(reviewTargets, targetCategoryEdits)!.outputs.map(output => {
                        const rows = output.results.flatMap(result => {
                          const item = classifications.find(item => item.patent.id === result.documentId);
                          return item ? [{ patent: item.patent, classification: result.classification }] : [];
                        });
                        const Title = needsConfirmation && !output.manualScope ? "summary" : "h3";
                        const Section = Title === "summary" ? "details" : "section";
                        return <Section key={output.targetId} className="space-y-3 rounded-xl border p-4">
                          <Title className={Title === "summary" ? "cursor-pointer font-semibold" : "break-words font-semibold"}>
                            {output.label}{output.partial ? "（仅明确部分）" : ""}
                          </Title>
                          {output.manualScope && <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
                              人工确认 · {scopeText(output.manualScope)}
                            </p>
                            {manualScopes.some(scope => scope.targetId === output.targetId) &&
                              <Button type="button" variant="ghost" size="sm" disabled={controlsDisabled || referencesChanged} onClick={() => {
                                setManualScopes(current => current.filter(scope => scope.targetId !== output.targetId));
                                setTargetCategoryEdits(edits => edits.filter(edit => edit.targetId !== output.targetId));
                              }}>撤销方案</Button>}
                          </div>}
                          <ClassificationTable items={rows} disabled={controlsDisabled} categoryDisabled={referencesChanged}
                            showEvidence={!!output.manualScope} onCategoryChange={(index, category) => {
                              const documentId = rows[index]?.patent.id;
                              if (documentId) setTargetCategoryEdits(edits => [...edits.filter(edit => edit.targetId !== output.targetId || edit.documentId !== documentId), { targetId: output.targetId, documentId, category }]);
                            }} plan={state?.retrievalPlan} conversationId={activeConversationId || undefined} />
                        </Section>;
                      })}
                    </div>}
                    {analysis?.state?.classificationV2 && !hasManualScopes && <div className="space-y-4" aria-label="逐评价方案分类结果">
                      <p className="text-sm text-muted-foreground">以下为按评价草案分别生成的候选分析，结论需结合原文证据和技术关系核实。</p>
                      {analysis.state.classificationV2.pendingParts?.map((part: { id: string; reason: string; featureIds: string[] }) => <AlertMessage key={part.id} tone="warning"><p>局部待核对：{formatClassificationExplanation(part.reason)}</p><p>{part.featureIds.map(id => analysis.state?.retrievalPlan?.targetStructure?.features.find((feature: { id: string; text: string }) => feature.id === id)?.text || id).join("；")}</p><p>请核对待确认的特征及其方案归属。</p></AlertMessage>)}
                      {analysis.state.classificationV2.outputs.map((output: { targetId: string; decisions: ClassificationDecisionV2[]; disclosureMatrix: Array<{ documentId: string; id: string; status: string; evidenceIds: string[] }>; sourceWarnings?: string[]; truncated: boolean }) => <section key={output.targetId} className="space-y-2 rounded-xl border p-4">
                        <h3 className="font-semibold">{analysis.state?.classificationV2?.branchScopes?.find((scope: { targetId: string }) => scope.targetId === output.targetId)?.label || `评价对象 ${output.targetId}`}{analysis.state?.classificationV2?.branchScopes?.find((scope: { targetId: string }) => scope.targetId === output.targetId)?.partial ? "（仅明确部分）" : ""}</h3>
                        {output.sourceWarnings?.map(warning => <AlertMessage key={warning} tone="warning">{formatClassificationExplanation(warning)}</AlertMessage>)}
                        {output.truncated && <AlertMessage tone="warning">候选组合超过本次分析上限，尚未穷尽。</AlertMessage>}
                        {!!output.disclosureMatrix.length && <details><summary className="cursor-pointer text-sm font-medium">查看逐项公开矩阵</summary>
                          {output.disclosureMatrix.map((item, i) => <p key={`${item.documentId}-${item.id}-${i}`} className="text-sm">{item.documentId} · {item.id}：{formatClassificationExplanation(item.status)}{item.evidenceIds.length ? `（${item.evidenceIds.join("、")}）` : ""}</p>)}
                        </details>}
                        {output.decisions.map((decision, index) => <div key={`${output.targetId}-${index}`} className="space-y-1 border-t py-2 text-sm">
                          <p className="font-medium">{"documentId" in decision ? decision.documentId : "documentIds" in decision ? decision.documentIds?.join(" + ") : ""}：{({ X_NOVELTY_CANDIDATE: "X 候选（新颖性）", X_INVENTIVENESS_CANDIDATE: "X 候选（创造性）", Y_COMBINATION_CANDIDATE: "Y 组合候选", A_CANDIDATE: "A 候选", NOT_X: "已评价范围内未支持单篇 X", COMBINATION_NOT_SUPPORTED: "已评价组合未获支持", UNCERTAIN: "待核实", SPECIAL_RECHECK: "特殊情形待核实", IRRELEVANT: "不相关", X_RECHECK: "X 待核实", Y_RECHECK: "Y 待核实" } as const)[decision.result]}</p>
                          <p>{formatClassificationExplanation(decision.reason)}</p>
                          <div className="flex flex-wrap gap-2">{("documentId" in decision && decision.documentId ? [decision.documentId] : "documentIds" in decision ? decision.documentIds || [] : []).map(id => {
                            const patent = classifications.find(item => item.patent.id === id)?.patent;
                            return patent && patent.source !== "uploaded" && <PatentQuickAnalysis key={id} number={formatPatentPublicationNumber(patent)} title={patent.title} disabled={controlsDisabled} />;
                          })}</div>
                          {"distinguishingFeatureIds" in decision && <p>区别特征：{decision.distinguishingFeatureIds.join("、")}；实际技术问题：{decision.actualTechnicalProblem}</p>}
                          {decision.result === "Y_COMBINATION_CANDIDATE" && <p>最接近文献：{decision.closestDocumentId}；组合理由：{formatClassificationExplanation(decision.motivation)}；组合障碍：{decision.obstacles.length ? decision.obstacles.map(formatClassificationExplanation).join("；") : "未报告"}</p>}
                          {decision.missingInformation.some(reason => reason !== decision.reason) && <p>待核实：{decision.missingInformation.filter(reason => reason !== decision.reason).map(formatClassificationExplanation).join("；")}</p>}
                          {[...decision.evidenceIds, ...("commonKnowledgeEvidenceIds" in decision ? decision.commonKnowledgeEvidenceIds : [])].map(id => {
                            const evidence = analysis.state!.classificationV2!.evidence.find((item: { id: string }) => item.id === id);
                            return evidence && <details key={id}><summary>证据 {evidence.locator}</summary><p className="whitespace-pre-wrap break-words">{evidence.text}</p></details>;
                          })}
                        </div>)}
                      </section>)}
                    </div>}
                    {classifications.length > 0 && (!hasTargetAnalysisResults || needsConfirmation) && (!analysis?.state?.classificationV2?.branchScopes || !!hasManualScopes) && (
                      <ClassificationTable
                        items={classifications}
                        plan={analysis?.state?.retrievalPlan}
                        conversationId={activeConversationId}
                        evidenceOnly={needsConfirmation}
                        onRequestScheme={needsConfirmation && manualScopes.length < 16 ? () => setConfirmingScheme(true) : undefined}
                        disabled={controlsDisabled}
                        categoryDisabled={referencesChanged}
                        onCategoryChange={(index, category) =>
                          setClassifications((items) =>
                            items.map((item, i) =>
                              i === index
                                ? {
                                    ...item,
                                    classification: changeCategory(
                                      state?.classifications?.find(row => row.patent.id === item.patent.id)?.classification ?? item.classification,
                                      category,
                                    ),
                                  }
                                : item,
                            ),
                          )
                        }
                      />
                    )}
                    <div className="flex justify-end">
                      <Button
                        disabled={controlsDisabled || referencesChanged}
                        onClick={() =>
                          resume("classification-review", "approve", {
                            classifications: needsConfirmation || hasTargetAnalysisResults ? [] : classifications.map(({ patent, classification }) =>
                              ({ patent: { id: patent.id }, classification: { category: classification.category } })),
                            targetCategoryEdits, manualScopes,
                          })
                        }
                      >
                        确认比对，评估提案
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </>
            )}

            {reportOpen && hasEvaluation && reportView === "evaluation" && (
              <>
                <ReportPageHeader view="evaluation">
                  请确认车型应用和标准适配专利信息。维权性由系统判断，无法判断时可由用户选择。
                </ReportPageHeader>
                <Card>
                  <CardContent className="space-y-4">
                    <ReportEvaluationForm
                      value={evaluation}
                      onChange={value => { setEvaluation(value); evaluationDraftSave.save(value); }}
                      disabled={controlsDisabled}
                      authorizationBasis={buildScopedAuthorizationBasis(analysis?.state) ?? analysis?.pendingApproval?.data?.authorizationBasis ?? analysis?.state?.authorizationBasis}
                      enforceabilityAssessment={analysis?.pendingApproval?.data?.enforceabilityAssessment || analysis?.state?.enforceabilityAssessment}
                    />
                    {evaluationDraftSave.status === "error" && <AlertMessage tone="error">草稿保存失败，返回或提交时会重试。</AlertMessage>}
                    <div className="flex justify-end">
                      <Button
                        disabled={controlsDisabled || !evaluationReady}
                        onClick={() =>
                          resume("evaluation-input", "approve", {
                            evaluationConfirmation: evaluation,
                          })
                        }
                      >
                        生成报告预览
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </>
            )}

            {previewOpen && state && (
              <>
                <ReportPageHeader view="preview">
                  {completed ? "报告已保存，可再次下载 Word 文件。" : "核对文献、提案评估和结论。下载 Word 文件时会自动保存当前结论。"}
                </ReportPageHeader>
                <Card>
                  <CardContent className="space-y-4">
                    <ReportPreview
                      data={buildReportPreviewData(state, completed ? undefined : conclusion)}
                      onConclusionChange={completed ? undefined : setConclusion}
                      disabled={controlsDisabled}
                    />
                    {!completed && !state.evaluationConfirmation && (
                      <p className="text-sm text-muted-foreground">
                        请先在提案评估中确认车型应用和标准适配专利信息。
                      </p>
                    )}
                    <div className="flex justify-end border-t pt-4">
                      <Button
                        disabled={controlsDisabled || (!completed && (!conclusion.trim() || !state.evaluationConfirmation))}
                        onClick={() => completed ? exportReport() : resume("final-report", "approve", { conclusion })}
                      >
                        {controlsDisabled ? <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
                        {controlsDisabled ? "正在准备 Word 文件…" : "下载 Word 文件"}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </>
            )}
          </ReportToolPanel>
        </ReportLoadingContext.Provider>
      </section>
    </main>
  );
}
