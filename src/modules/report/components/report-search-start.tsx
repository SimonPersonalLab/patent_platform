"use client";

import { initialExploration, scopeCodes } from "@/modules/patent-search/contracts/exploration";
import { featureText, positiveText, retainedUnits, sharedSearch } from "@/modules/patent-search/domain/search-units";
import { SearchInputs } from "./search-modes";
import { AlertMessage } from "@/shared/ui/alert";
import { useMemo, useRef, useState } from "react";
import { AlignLeft, FileSearch, FileUp, ListTree, Loader2, Paperclip, RotateCcw, Tags, Trash2 } from "lucide-react";
import { patentSearchStrategySchema, type SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { PatentFilterDialog } from "@/modules/patent-search/components/patent-search-filters";
import { FormulaGroupEditor } from "@/modules/patent-search/components/formula-group-editor";
import { FormulaFieldDialog } from "@/modules/patent-search/components/keyword-field-dialog";
import { readFormulaGroups } from "@/modules/patent-search/domain/formula-groups";
import { compactFeatureFormula, simplifyPatentFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { FormulaSimplificationPreview } from "@/modules/patent-search/components/formula-simplification-preview";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { parsePatentNumber } from "@/modules/patents/domain/patent-number";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/utils";
import { describeSearchFilters } from "../domain/search-conditions";
import { keywordInputSchema, MAX_FORMULA_KEYWORDS } from "../domain/keyword-input";
import { ReportLoading } from "./report-step-heading";

const sources = [
  { id: "text", icon: AlignLeft, label: "输入文本" },
  { id: "file", icon: FileUp, label: "上传交底书" },
  { id: "keywords", icon: Tags, label: "输入关键词" },
] as const;
export type ReportInputMode = typeof sources[number]["id"];
const keywordExample = "柔性导电基底，碳系导电薄膜";

export function ReportSearchStart({
  mode, onModeChange, text, onTextChange, keywordText, onKeywordChange, file, onFileChange, onSubmit, onError, busy,
}: {
  mode: ReportInputMode;
  onModeChange: (mode: ReportInputMode) => void;
  text: string;
  onTextChange: (text: string) => void;
  keywordText: string;
  onKeywordChange: (text: string) => void;
  file: File | null;
  onFileChange: (file: File | null) => void;
  onSubmit: () => void;
  onError: (message: string) => void;
  busy: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const byKeyword = mode === "keywords";
  const value = byKeyword ? keywordText : text;
  const update = byKeyword ? onKeywordChange : onTextChange;
  const parsed = byKeyword ? keywordInputSchema.safeParse(keywordText) : null;
  const validation = parsed && !parsed.success && keywordText.trim() ? parsed.error.issues[0].message : "";
  const ready = mode === "file" ? !!file : parsed ? parsed.success : text.trim().length >= 20;
  return (
    <section className="space-y-6" aria-labelledby="formula-source">
      <div className="space-y-2">
        <h2 id="formula-source" className="text-2xl font-semibold tracking-tight sm:text-3xl">技术方案</h2>
        <p className="text-[15px] leading-6 text-muted-foreground">{byKeyword
          ? "用逗号、顿号或换行分隔关键词，重复词自动合并。"
          : mode === "file" ? "从交底书中提取技术特征，生成可编辑的检索式。" : "描述关键结构和工作方式，生成可编辑的检索式。"}</p>
        <ReportLoading />
      </div>
      <div className="input-surface rounded-2xl border border-input bg-card px-3 shadow-sm focus-within:border-ring sm:px-6">
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-1 border-b py-2 sm:min-h-[4.25rem]">
          <div role="group" aria-label="技术方案来源" className="inline-flex min-w-0 gap-0.5 sm:gap-1">
            {sources.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" disabled={busy} aria-pressed={id === mode}
                onClick={() => { onError(""); onModeChange(id); }}
                className={cn("inline-flex min-h-9 items-center gap-2 whitespace-nowrap rounded-lg px-1.5 text-xs font-medium min-[390px]:text-sm min-[880px]:px-3", id === mode ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
                <Icon className="hidden size-4 min-[880px]:block" aria-hidden="true" />{label}
              </button>
            ))}
          </div>
          <Button type="button" variant="ghost" size="sm" className="shrink-0 px-1 text-muted-foreground max-sm:size-8 max-sm:p-0 sm:px-2"
            aria-label={mode === "file" ? "移除已选交底书" : byKeyword ? "清空关键词" : "清空文本"}
            disabled={busy || !(mode === "file" ? file : value)} onClick={() => { onError(""); if (mode === "file") onFileChange(null); else update(""); }}>
            <Trash2 /><span className="hidden sm:inline">清空</span>
          </Button>
        </div>
        {mode !== "file" ? (
            <Textarea aria-label={byKeyword ? "检索关键词" : "技术方案文本"} value={value} onChange={event => update(event.target.value)}
              aria-describedby={validation ? "formula-source-hint formula-source-error" : "formula-source-hint"} aria-invalid={!!validation}
              placeholder={byKeyword ? `例如：${keywordExample}` : "描述要解决的技术问题、关键结构或步骤，以及它们之间的关系。"}
              maxLength={byKeyword ? 2000 : 120000} disabled={busy}
              className="min-h-48 max-h-[45vh] resize-y rounded-none border-0 bg-transparent px-0 py-5 text-base leading-8 shadow-none focus-visible:ring-0 focus-visible:outline-none md:text-base dark:bg-transparent" />
        ) : (
          <div className={cn("my-4 flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center", dragging ? "border-foreground bg-muted" : "border-input")}
            onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              if (busy) return;
              if (event.dataTransfer.files.length !== 1) return onError("每次请选择一份交底书");
              onFileChange(event.dataTransfer.files[0]);
            }}>
            <p className="max-w-full break-all font-medium">{file?.name || "将交底书拖到这里"}</p>
            <p className="text-sm text-muted-foreground">DOC、DOCX、PDF 或 TXT，最大 10 MB</p>
            <div className="flex items-center gap-2">
              <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}><Paperclip />{file ? "更换交底书" : "选择交底书"}</Button>
            </div>
            <input ref={fileInput} id="report-disclosure-file" aria-label="上传专利交底书" type="file" className="hidden" accept=".doc,.docx,.pdf,.txt"
              disabled={busy} onChange={event => {
                if (event.target.files?.[0]) onFileChange(event.target.files[0]);
                event.target.value = "";
              }} />
          </div>
        )}
        {validation && <AlertMessage id="formula-source-error" tone="error">{validation}</AlertMessage>}
        <div className="flex flex-wrap items-center justify-between gap-3 py-4 sm:py-5">
          <div id="formula-source-hint" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
            {mode === "file" ? "每次选择 1 份" : parsed ? <>
              {!validation && <span aria-live="polite" className="tabular-nums">{parsed.success ? parsed.data.length : 0} / {MAX_FORMULA_KEYWORDS} 个关键词</span>}
              <span>默认用 AND 连接</span>
            </> : <>
              <span className="tabular-nums">{text.trim().length.toLocaleString()} / 120,000 字</span>
              <span className="border-l pl-3">至少 20 字</span>
            </>}
          </div>
          <Button size="lg" disabled={busy || !ready} aria-busy={busy} onClick={onSubmit} className="h-11 rounded-lg px-6 max-sm:w-full">
            {busy ? "正在生成…" : <><FileSearch />生成检索式</>}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function newSearchDraft(formula = "", filters?: SearchStrategy): SearchStrategy {
  // 检索式已经包含关键词和 IPC，重新提交时只需另带高级筛选字段。
  return {
    topic: "", formula, keywords: [], ipcCodes: [], keywordMatch: "all", searchScope: "all", limit: 50, explanation: "",
    exploration: filters?.exploration,
    formulaLabels: filters?.exploration?.retainFeatures || filters?.formulaLabels?.formula === formula ? filters?.formulaLabels : undefined,
    docNumber: filters?.docNumber, applicant: filters?.applicant, kind: filters?.kind,
    appDateFrom: filters?.appDateFrom, appDateTo: filters?.appDateTo,
    dateFrom: filters?.dateFrom, dateTo: filters?.dateTo, sortBy: filters?.sortBy ?? "relevance",
  };
}

export function PatentQueryForm({ draft, onChange, busy, onSubmit, onError, originalFormula, incoming, grouped: mode, onGrouped }: {
  grouped?: boolean;
  onGrouped?: (value: boolean) => void;
  draft: SearchStrategy;
  onChange: (value: SearchStrategy) => void;
  busy: boolean;
  onSubmit: (strategy: SearchStrategy) => void;
  onError: (error: string) => void;
  originalFormula: string;
  incoming?: boolean;
}) {
  const options = draft.exploration ?? { ...initialExploration(), mode: "hybrid" as const };
  const raw = draft.formula || "";
  const formula = raw.trim();
  const activeLabels = useMemo(() => retainedUnits(formula, draft.formulaLabels, options.retainFeatures).length
    ? draft.formulaLabels : undefined, [formula, draft.formulaLabels, options.retainFeatures]);
  const fromFeatures = activeLabels?.formula === formula;
  const filters = describeSearchFilters(draft);
  const hasFilter = filters.length > 0;
  if (draft.sortBy !== "relevance") filters.push(draft.sortBy === "pub_date_desc" ? "公开日从新到旧" : "公开日从早到晚");
  const number = parsePatentNumber(formula)?.normalized;
  const hasScope = options.ipcPolicy === "strict" && scopeCodes(options.ipc).length > 0;
  const exact = !!(number || draft.docNumber);
  const text = activeLabels ? featureText(activeLabels, options.semanticText) : options.semanticText.trim();
  const ready = exact || !!(formula || text || hasFilter || hasScope);
  // 文本显示简式，分组编辑仍按原特征拆分，避免化简合并同义组或提取公因子后丢失边界。
  const branches = fromFeatures && draft.formulaLabels!.features.length > 1
    ? draft.formulaLabels!.features.map(item => "(" + item.formula + ")") : undefined;
  const groupText = branches?.join(" " + draft.formulaLabels?.connector + " ") ?? raw;
  const parsedFormula = useMemo(() => {
    if (!formula || number) return null;
    try {
      const simplified = simplifyPatentFormula(formula);
      try { return { groups: readFormulaGroups(groupText), simplified }; }
      catch { return { groups: readFormulaGroups(raw), simplified, fallback: true }; }
    }
    catch (cause) { return { error: cause instanceof Error ? cause.message : "请检查检索式" }; }
  }, [raw, formula, number, groupText]);
  const [localMode, setLocalMode] = useState<boolean>();
  const grouped = (onGrouped ? mode : localMode) ?? (!fromFeatures && raw === originalFormula && (parsedFormula?.groups?.rows.length || 0) > 1);
  const setGrouped = onGrouped ?? setLocalMode;
  const [showIssue, setShowIssue] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusText = () => requestAnimationFrame(() => input.current?.focus());
  const generated = useRef<Pick<SearchStrategy, "formulaLabels"> | null>(null);
  const setQuery = (value: string) => {
    if (draft.formulaLabels && raw === originalFormula) {
      generated.current = { formulaLabels: draft.formulaLabels };
    }
    if (draft.formulaLabels && branches) {
      const connector = (["AND", "OR"] as const).find(op => branches.join(" " + op + " ") === value);
      if (connector) {
        const formula = compactFeatureFormula(value);
        onChange({ ...draft, formula, formulaLabels: { ...draft.formulaLabels, formula, connector }, exploration: { ...options, retainFeatures: false } });
        setShowIssue(false);
        onError("");
        return;
      }
    }
    const restore = value === originalFormula && generated.current?.formulaLabels?.formula === value ? generated.current : null;
    // 恢复原检索式时只恢复表达式与分组，保留同一特征上单独编辑的向量文字。
    const original = restore?.formulaLabels;
    const labels = original && draft.formulaLabels ? {
      ...original,
      features: original.features.map((feature, i) => {
        const current = draft.formulaLabels?.features[i];
        return current && current.featureId === feature.featureId && current.label === feature.label
          ? { ...feature, vectorText: current.vectorText } : feature;
      }),
    } : original ?? draft.formulaLabels;
    onChange({ ...draft, formula: value, formulaLabels: labels, exploration: { ...options,
      retainFeatures: labels ? labels.formula !== value.trim() : undefined,
      semanticText: labels ? featureText(labels, options.semanticText) : options.semanticText,
    } });
    setShowIssue(false);
    onError("");
  };
  const submit = () => {
    if (number && draft.docNumber && draft.docNumber !== number)
      return onError("主输入框和高级筛选的公开号不一致，请保留一个号码");
    const labels = exact ? undefined : activeLabels;
    const generated = labels?.formula === formula && labels?.features.some(feature => feature.formulaSet);
    const expression = number ? undefined : generated ? formula : parsedFormula?.simplified || formula || undefined;
    // 带入的特征被清空时，不再从下方检索式反推语义描述。
    const hasSemantic = !!text || (!labels && !!expression && !!positiveText(expression));
    const mode = exact || !hasSemantic ? "formula" : expression ? "hybrid" : "semantic";
    const parsed = patentSearchStrategySchema.safeParse(sharedSearch({
      ...draft, exploration: { ...options, mode,
        semanticText: exact ? "" : text, retainFeatures: labels ? labels.formula !== expression : undefined,
        solutionText: undefined, includeSolution: undefined },
      formulaLabels: labels, formula: expression, docNumber: number || draft.docNumber,
      topic: (formula || draft.docNumber || draft.applicant || options.ipc || text || "按条件检索专利").slice(0, 300),
    }));
    if (!parsed.success) return onError(parsed.error.issues.map(issue => issue.message).join("。"));
    onSubmit(parsed.data);
  };
  return (
    <section className="@container/search-workbench flex flex-1 flex-col gap-5" aria-labelledby="patent-query-title">
      <div className="space-y-2">
        <h2 id="patent-query-title" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">专利检索</h2>

        <ReportLoading />
      </div>
      <SearchInputs exact={exact}
        onVectors={formulaLabels => {
          onChange({ ...draft, formulaLabels, exploration: { ...options, semanticText: featureText(formulaLabels) } });
          onError("");
        }}
        onDetach={() => onChange({ ...draft, formulaLabels: undefined,
          exploration: { ...options, retainFeatures: undefined, semanticText: "", solutionText: undefined, includeSolution: undefined } })}
        value={options} labels={activeLabels} formula={raw} disabled={busy}
        onChange={exploration => { onChange({ ...draft, exploration }); onError(""); }} />
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <label id="manual-query-label" className="font-medium" htmlFor={grouped ? undefined : "manual-query"}>检索式简化式</label>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <FormulaFieldDialog formula={number ? "" : formula} onChange={setQuery} disabled={busy} />
            <div role="group" aria-label="检索式编辑方式" className="inline-flex items-center gap-1 rounded-lg bg-muted p-1 @max-md/search-workbench:[&_button]:px-2 @max-md/search-workbench:[&_svg]:hidden @max-[18rem]/search-workbench:w-full @max-[18rem]/search-workbench:[&_button]:flex-1 @max-[18rem]/search-workbench:[&_button]:justify-center">
              <button type="button" aria-pressed={!grouped} aria-label="文本编辑" disabled={busy}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground hover:text-primary disabled:opacity-50 aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-primary"
                onClick={() => { setGrouped(false); setShowIssue(false); focusText(); }}>
                <AlignLeft className="size-4" aria-hidden /><span>文本<span className="@min-[18rem]/search-workbench:@max-md/search-workbench:hidden">编辑</span></span>
              </button>
              <button type="button" aria-pressed={grouped} aria-label="分组编辑" disabled={busy || !parsedFormula} title="按组调整逻辑关系"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground hover:text-primary disabled:opacity-50 aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-primary"
                onClick={() => {
                  if (!parsedFormula?.groups) { setShowIssue(true); focusText(); return; }
                  setGrouped(true);
                  onError("");
                }}>
                <ListTree className="size-4" aria-hidden /><span>分组<span className="@min-[18rem]/search-workbench:@max-md/search-workbench:hidden">编辑</span></span>
              </button>
            </div>
          </div>
        </div>
        <div className="input-surface min-w-0 rounded-2xl border border-input bg-card px-3 sm:px-5">
          {parsedFormula?.groups && <FormulaGroupEditor formula={parsedFormula.fallback ? raw : groupText} groups={parsedFormula.groups} onChange={setQuery} visible={grouped} disabled={busy} />}
          {(!grouped || !parsedFormula?.groups) && (
            <Textarea ref={input} aria-label={incoming ? "完整检索式" : undefined} id="manual-query" rows={3} value={raw} disabled={busy}
              placeholder={'例如 电池液冷、CN212485369U 或 ("电池" OR "电芯") AND "液冷"'}
              aria-invalid={showIssue && !!parsedFormula?.error}
              aria-describedby={showIssue ? "manual-query-issue" : undefined}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing && ready) {
                  event.preventDefault();
                  submit();
                }
              }}
              className="block min-h-32 max-h-80 min-w-0 resize-y rounded-none border-0 bg-transparent px-0 py-4 leading-7 shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent" />
          )}
          {showIssue && parsedFormula?.error && <AlertMessage id="manual-query-issue" tone="error" className="mb-3">{parsedFormula.error}。请在文本编辑中修正后再分组。</AlertMessage>}
          {!fromFeatures && <FormulaSimplificationPreview original={formula} simplified={parsedFormula?.simplified} />}
        </div>
      </div>
      {!!filters.length && <ul className="flex flex-wrap gap-2 text-sm" aria-label="当前筛选条件">
        {filters.map(item => <li key={item} className="max-w-full rounded-md bg-muted px-3 py-1.5 break-words">{item}</li>)}
      </ul>}
      <div role="group" aria-label="检索操作"
        className="mt-auto grid grid-cols-[auto_1fr_auto] items-center gap-2 border-t pt-4 @max-xs/search-workbench:gap-x-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label="清空条件"
              className="-ml-1 size-10 text-muted-foreground sm:-ml-2.5 hover:text-destructive" disabled={busy || (!draft.formula && !filters.length && !options.semanticText && !options.ipc)}
              onClick={() => {
                if (raw === originalFormula && activeLabels) generated.current = { formulaLabels: activeLabels };
                onChange(newSearchDraft());
                onError("");
                setGrouped(false);
                setShowIssue(false);
                focusText();
              }}>
              <Trash2 aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>清空检索内容和筛选条件</TooltipContent>
        </Tooltip>
        {originalFormula && originalFormula !== formula && (
          <Button type="button" size="sm" variant="ghost" className="justify-self-start text-primary @max-[31rem]/search-workbench:col-span-full @max-[31rem]/search-workbench:row-start-1" disabled={busy}
            onClick={() => { setGrouped(false); setQuery(originalFormula); focusText(); }}>
            <RotateCcw />使用生成的检索式
          </Button>
        )}
        <div className="col-start-3 flex items-center gap-2 [&>button]:h-10 @max-xs/search-workbench:gap-1 @max-xs/search-workbench:[&>button]:px-2 @max-[18rem]/search-workbench:[&>button[aria-haspopup=dialog]>svg]:hidden">
          <PatentFilterDialog idPrefix="manual-report" strategy={draft} disabled={busy}
            onChange={changes => { onChange({ ...draft, ...changes }); onError(""); }} />
          <Button type="button" size="lg" className="rounded-lg" disabled={busy || !ready} onClick={submit}>
            {busy && <Loader2 className="animate-spin @max-xs/search-workbench:hidden" />}{busy ? "正在检索…" : "检索专利"}
          </Button>
        </div>
      </div>
    </section>
  );
}
