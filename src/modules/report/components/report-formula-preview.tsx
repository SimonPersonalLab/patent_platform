"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { FormulaOperatorEditor } from "@/modules/patent-search/components/formula-operator-editor";
import { FormulaFieldDialog } from "@/modules/patent-search/components/keyword-field-dialog";
import { parsePatentFormula, standardizePatentFormula } from "@/modules/patent-search/domain/formula";
import { buildIpcFormula, buildPatentSearchFormula, type KeywordRelationGroup } from "@/modules/patent-search/domain/formula-builder";

type FormulaMode = "keywords" | "keywords_ipc" | "ipc";
export type FormulaPreviewValue = { inputKey: string; formula: string; ready: boolean; mode?: FormulaMode; edited?: boolean };
export function reportFormulaInputKey(keywords: string[], ipcCodes: string[], keywordGroups?: KeywordRelationGroup[]) {
  return JSON.stringify({ keywords, ipcCodes, ...(keywordGroups !== undefined ? { keywordGroups } : {}) });
}

export function ReportFormulaPreview({ keywords, ipcCodes, keywordGroups, initialFormula, savedPreview, onChange, onLoadingChange, disabled = false }: {
  keywords: string[];
  ipcCodes: string[];
  keywordGroups?: KeywordRelationGroup[];
  initialFormula: string;
  savedPreview?: { formula: string; mode?: FormulaMode };
  onLoadingChange?: (loading: boolean) => void;
  onChange: (value: FormulaPreviewValue) => void;
  disabled?: boolean;
}) {
  const [mode, setMode] = useState<FormulaMode | null>(savedPreview?.mode ?? null);
  const selectedMode = ipcCodes.length ? mode || "keywords_ipc" : "keywords";
  const inputKey = reportFormulaInputKey(keywords, ipcCodes, keywordGroups);
  const originalKey = useRef(inputKey);
  const [value, setValue] = useState<FormulaPreviewValue>({ inputKey: "", formula: "", ready: false });
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!loading) return;
    onLoadingChange?.(true);
    return () => onLoadingChange?.(false);
  }, [loading, onLoadingChange]);
  const [syntaxError, setSyntaxError] = useState("");
  const [notice, setNotice] = useState("");
  const validate = (formula: string) => {
    try { parsePatentFormula(formula); return ""; }
    catch (cause) { return cause instanceof Error ? cause.message : "检索式语法不正确"; }
  };
  useEffect(() => {
    const controller = new AbortController();
    const publish = (formula: string, ready: boolean) => {
      const issue = formula ? validate(formula) : "";
      const next = { inputKey, formula, ready: ready && !issue, mode: mode ?? undefined };
      setValue(next);
      onChange(next);
      setSyntaxError(issue);
    };
    setError("");
    setNotice("");
    setSyntaxError("");
    setLoading(false);
    if (savedPreview && !attempt && inputKey === originalKey.current && mode === (savedPreview.mode ?? null)) {
      const formula = savedPreview.formula;
      const issue = validate(formula);
      const next = { inputKey, formula, ready: !!formula.trim() && !issue, mode: mode ?? undefined, edited: true };
      setValue(next);
      onChange(next);
      setSyntaxError(issue);
      return () => controller.abort();
    }
    publish("", false);
    const input = JSON.parse(inputKey) as { keywords: string[]; ipcCodes: string[]; keywordGroups?: KeywordRelationGroup[] };
    if (selectedMode === "ipc") {
      try { publish(buildIpcFormula(input.ipcCodes), true); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "请检查 IPC 分类号"); }
      return () => controller.abort();
    }
    if (!input.keywords.length) return () => controller.abort();
    if (mode) {
      publish(buildPatentSearchFormula(input.keywords, selectedMode === "keywords" ? [] : input.ipcCodes, input.keywordGroups), true);
      return () => controller.abort();
    }
    if (!attempt && inputKey === originalKey.current && initialFormula.trim()) {
      publish(standardizePatentFormula(initialFormula), true);
      return () => controller.abort();
    }
    if (input.keywordGroups !== undefined) {
      // 用户已确认分组，直接构建表达式，避免模型重分组或限流降级覆盖 OR。
      publish(buildPatentSearchFormula(input.keywords, input.ipcCodes, input.keywordGroups), true);
      return () => controller.abort();
    }
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/report/search-formula-generation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...input, outputFormat: input.ipcCodes.length ? "format1" : "format2" }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || typeof data.formula !== "string" || !data.formula.trim())
          throw new Error(data.error || "检索式生成失败，请重试");
        if (!controller.signal.aborted) {
          publish(data.formula, true);
          setNotice(typeof data.notice === "string" ? data.notice : "");
          setLoading(false);
        }
      } catch (cause) {
        if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : "检索式生成失败，请重试"); setLoading(false); }
      }
    }, 500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [inputKey, initialFormula, attempt, onChange, mode, selectedMode, savedPreview]);
  const editFormula = (formula: string) => {
    const issue = validate(formula);
    const next = { inputKey, formula, ready: !issue, mode: mode ?? undefined, edited: true };
    setValue(next);
    setSyntaxError(issue);
    setError("");
    setNotice("");
    onChange(next);
  };
  return (
    <section aria-label="检索式预览" className="space-y-3 rounded-xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">检索式</h3>
        <select aria-label="检索方式" value={selectedMode} disabled={disabled}
          className="h-9 rounded-md border bg-background px-3 text-sm"
          onChange={event => { setAttempt(count => count + 1); setMode(event.target.value as FormulaMode); }}>
          <option value="keywords">关键词检索</option>
          <option value="keywords_ipc" disabled={!ipcCodes.length}>关键词＋IPC 检索</option>
          <option value="ipc" disabled={!ipcCodes.length}>仅 IPC</option>
        </select>
        <FormulaFieldDialog formula={value.inputKey === inputKey ? value.formula : ""}
          onChange={editFormula} disabled={disabled || loading || selectedMode === "ipc"} />
      </div>
      <p id="report-formula-help" className="text-sm text-muted-foreground">可通过下拉选项切换 AND、OR，结果过少时可改为 OR 放宽条件。下方文本仍可编辑关键词和括号。</p>
      <FormulaOperatorEditor formula={value.inputKey === inputKey ? value.formula : ""} onChange={editFormula} disabled={disabled || loading || (selectedMode !== "ipc" && !keywords.length)} />
      <Textarea
        aria-label="检索式"
        aria-describedby="report-formula-help report-formula-status"
        aria-invalid={Boolean(syntaxError)}
        disabled={disabled || loading || (selectedMode !== "ipc" && !keywords.length)}
        value={value.inputKey === inputKey ? value.formula : ""}
        onChange={(event) => editFormula(event.target.value)}
        placeholder={loading ? "正在生成检索式…" : selectedMode !== "ipc" && !keywords.length ? "请先添加关键词" : "输入检索式，例如：(TIAB-DWPI=(电机 AND 转子))AND(IPC=(H02K))"}
        className="min-h-32 break-all font-mono text-sm leading-relaxed"
      />
      <div id="report-formula-status" aria-busy={loading}>
        {syntaxError || error ? <AlertMessage tone="error">{syntaxError || error}</AlertMessage>
          : notice ? <AlertMessage tone="warning">{notice}</AlertMessage>
          : loading || (selectedMode !== "ipc" && !keywords.length) ? null
          : <p className="text-sm text-muted-foreground">确认后将按当前检索式检索。修改上方关键词或 IPC 会重新生成并覆盖此处内容。</p>}
      </div>
      <Button type="button" variant="outline" disabled={disabled || loading || (selectedMode !== "ipc" && !keywords.length)} onClick={() => setAttempt((count) => count + 1)}>{error || selectedMode === "ipc" ? "重新生成检索式" : "按关键词重新生成"}</Button>
    </section>
  );
}
