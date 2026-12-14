"use client";

import { useRef, useState } from "react";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/utils";
import { patentNumberForAnalysis } from "@/modules/patents/domain/patent-number";
import { fileIssue, MAX_REFERENCE_FILES, publicationIssue, splitPublicationNumbers, type Publication } from "../domain/reference-input";
import { AlignLeft, FileUp, Loader2, Paperclip, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { formatPatentPublicationNumber } from "../domain/comparison-summary";
import { MAX_SELECTED_PATENTS } from "../domain/search-conditions";
import type { Patent } from "./report-patent-selection";
import { ReportPageHeader } from "./report-step-heading";
import type { ReportWorkflowContext } from "../contracts";

type Uploads = NonNullable<ReportWorkflowContext["uploadedReferences"]>;

function ReferenceRow({ item, fileName, byNumber, onRemove, onDate, busy }: {
  item: Publication; fileName?: string; byNumber?: boolean; onRemove: () => void; onDate?: (date: string) => void; busy: boolean;
}) {
  const number = patentNumberForAnalysis(item.docNumber || "", item.kind) || formatPatentPublicationNumber({ ...item, docNumber: item.docNumber || "" });
  const title = item.title || fileName?.replace(/\.[^.]+$/, "") || number;
  return (
    <li className="flex items-center gap-2 py-3.5 text-sm">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_13rem]">
          <p className="break-words font-medium [overflow-wrap:anywhere]" title={fileName}>{title}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-mono">{number}</span>
            {fileName && <span title={fileName}>{fileName.split(".").pop()?.toUpperCase()} 上传</span>}
          </div>
        </div>
        {onDate ? <label className="flex items-center gap-2 text-xs text-muted-foreground">公开日
          <input type="date" aria-label={fileName + " 公开日"} className="min-w-0 rounded-md border bg-background px-2 py-1" value={item.pubDate || ""} disabled={busy}
            onChange={event => onDate(event.target.value)} />
        </label> : item.pubDate && <span className="text-xs text-muted-foreground">公开日 {item.pubDate}</span>}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`移除 ${byNumber ? number : fileName || title}`} disabled={busy} onClick={onRemove}><X /></Button>
    </li>
  );
}

export function ReportMaterials({
  solution, onSolution, fixedSolution, fromFormula, extracting, onReadFile, selected, onRemove, uploads, onUploads,
  onUpload, numbers, onNumbers, busy, onSubmit, onUseSolution, publications = [], onAddNumbers, onRemoveNumber,
}: {
  solution: string;
  onSolution: (text: string) => void;
  fixedSolution: boolean;
  fromFormula: boolean;
  extracting: boolean;
  onReadFile: (file: File) => void;
  selected: Patent[];
  onRemove: (id: string) => void;
  onUseSolution?: () => void;
  uploads: Uploads;
  onUploads: (uploads: Uploads) => void;
  onUpload: (files: File[]) => void;
  publications: Publication[];
  onAddNumbers: (values: string[]) => void;
  onRemoveNumber: (index: number) => void;
  numbers: string;
  onNumbers: (numbers: string) => void;
  busy: boolean;
  onSubmit: (numbers: string[]) => void;
}) {
  const material = useRef<HTMLInputElement>(null);
  const references = useRef<HTMLInputElement>(null);
  const entered = splitPublicationNumbers(numbers);
  const [mode, setMode] = useState<"number" | "file">("number");
  const [dragging, setDragging] = useState(false);
  const count = selected.length + publications.length;
  const total = count + uploads.length;
  const addNumbers = () => {
    if (busy) return;
    const issue = publicationIssue(entered, [...selected, ...publications, ...uploads], count);
    if (issue) return toast.error(issue);
    onAddNumbers(entered);
  };
  const upload = (files: File[]) => {
    if (!files.length || busy) return;
    if (uploads.length + files.length > MAX_REFERENCE_FILES) return toast.error(`最多可上传 ${MAX_REFERENCE_FILES} 篇对比文献`);
    const names = new Set(uploads.map(item => item.fileName));
    for (const file of files) {
      const issue = fileIssue(file);
      if (issue) return toast.error(`${file.name}：${issue}`);
      if (names.has(file.name)) return toast.error(`已选择同名文件「${file.name}」，请勿重复上传`);
      names.add(file.name);
    }
    onUpload(files);
  };
  const carried = fromFormula || fixedSolution;
  const length = solution.trim().length;
  const hasEnough = (fixedSolution ? length > 0 : length >= 20 && length <= 50000)
    && total > 0 && count <= MAX_SELECTED_PATENTS && !numbers.trim();
  return (
    <section className="space-y-6" aria-labelledby="report-materials-label">
      <ReportPageHeader view="materials">
        {carried || extracting
          ? "核对技术方案，选择或补充对比文献后即可生成报告。"
          : "提供技术方案和对比文献即可生成报告。"}比对完成后，可复核结果并导出 Word。
      </ReportPageHeader>
      <div data-edit-container className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="report-target-solution" className="text-lg font-semibold">待比对的技术方案</label>
          <div className="ml-auto flex items-center gap-2 empty:hidden">
            {onUseSolution && <Button type="button" variant="ghost" size="sm" className="max-sm:px-1.5" disabled={busy} onClick={onUseSolution}>带入最新技术方案</Button>}
            {!carried && !extracting &&
              <button type="button" className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap text-sm hover:underline" disabled={busy} onClick={() => material.current?.click()}>
                <Paperclip className="size-4" />导入交底书
              </button>}
          </div>
        </div>
        <input type="file" hidden disabled={busy} ref={material} aria-label="导入技术方案文件" accept=".doc,.docx,.pdf,.txt" onChange={event => {
          if (event.target.files?.[0]) onReadFile(event.target.files[0]);
          event.target.value = "";
        }} />
        <Textarea id="report-target-solution" readOnly={fixedSolution} disabled={busy} value={solution} onChange={event => onSolution(event.target.value)}
          className="min-h-32 max-h-60 resize-y rounded-xl border-border bg-card p-4 leading-7 read-only:bg-card md:text-[15px]"
          placeholder={extracting ? "正在提取技术方案…" : carried ? undefined : "粘贴需要比对的方案，至少 20 字。也可导入交底书后核对正文。"} maxLength={50000} />
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <div data-edit-toolbar className="flex w-[100px]" />
          {!fixedSolution && solution && <p className="min-w-0 flex-1 text-right text-xs text-muted-foreground">
            {length < 20 ? "请补充至至少 20 字 · " : length > 50000 ? "请精简至 50,000 字以内 · " : ""}
            {length.toLocaleString()} / 50,000 字
          </p>}
        </div>
      </div>
      <div data-edit-container className="space-y-3">
        <div className="flex min-h-8 items-center justify-between gap-2">
          <h3 className="text-lg font-semibold">对比文献</h3>
          <div data-edit-toolbar className="flex" />
        </div>
        <div className="input-surface rounded-2xl border border-input bg-card px-3 pb-4 shadow-sm sm:px-6 sm:pb-5">
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-1 border-b py-2 sm:min-h-[4.25rem]">
            <div role="group" aria-label="添加对比文献方式" className="flex min-w-0 gap-1">
              {([["number", "补充公开号", AlignLeft], ["file", "上传对比文献", FileUp]] as const).map(([id, label, Icon]) =>
                <button type="button" key={id} aria-pressed={mode === id} disabled={busy} onClick={() => setMode(id)}
                  className={cn("inline-flex min-h-9 items-center gap-2 rounded-lg px-1.5 text-xs font-medium min-[390px]:text-sm sm:px-3", mode === id ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted")}>
                  <Icon aria-hidden="true" className="hidden size-4 sm:block" />{label}
                </button>)}
            </div>
            {mode === "number" && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground max-sm:size-8 max-sm:p-0"
              aria-label="清空公开号" disabled={busy || !numbers} onClick={() => onNumbers("")}>
              <Trash2 /><span className="hidden sm:inline">清空</span>
            </Button>}
          </div>
          {mode === "number" ? <>
            <Textarea id="report-numbers" aria-label="补充公开号" value={numbers} maxLength={500} onChange={event => onNumbers(event.target.value)} disabled={busy}
              onKeyDown={event => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  addNumbers();
                }
              }}
              placeholder="例如 CN210576040U，多个公开号可用逗号或换行分隔"
              className="min-h-28 max-h-52 resize-y rounded-none border-0 bg-transparent px-0 py-4 font-mono leading-7 focus-visible:ring-0" />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs leading-5 text-muted-foreground">已选及已添加 {count} / {MAX_SELECTED_PATENTS} 篇</span>
              <Button type="button" variant="outline" className="ml-auto text-primary" onClick={addNumbers} disabled={busy || !numbers.trim()}>
                <Plus />添加公开号
              </Button>
            </div>
          </> : <div className={cn("mt-4 flex flex-col items-center gap-2 rounded-xl border border-dashed p-5 text-center", dragging ? "border-primary bg-accent" : "border-input")}
            onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); upload(Array.from(event.dataTransfer.files)); }}>
            <p className="text-sm font-medium">将专利文献拖到这里，或选择文件上传</p>
            <p className="text-xs leading-5 text-muted-foreground">支持 PDF、DOCX、DOC、TXT，单篇不超过 10 MB，最多上传 {MAX_REFERENCE_FILES} 篇。</p>
            <Button type="button" variant="outline" disabled={busy || uploads.length >= MAX_REFERENCE_FILES} onClick={() => references.current?.click()}>
              <Paperclip />选择文件上传
            </Button>
            <input type="file" hidden multiple disabled={busy} ref={references} aria-label="选择对比文献文件" accept=".doc,.docx,.pdf,.txt" onChange={event => {
              const files = Array.from(event.target.files || []);
              event.target.value = "";
              upload(files);
            }} />
          </div>}
        </div>
        {total > 0 && <ul aria-label="已添加的对比文献" className="divide-y rounded-xl border bg-card px-4">
          {selected.map(item => <ReferenceRow key={item.id} item={item} busy={busy} onRemove={() => onRemove(item.id)} />)}
          {publications.map((item, index) => <ReferenceRow key={item.docNumber + (item.kind || "")} byNumber item={item} busy={busy} onRemove={() => onRemoveNumber(index)} />)}
          {uploads.map(file => <ReferenceRow key={file.id} item={file} fileName={file.fileName} busy={busy}
            onDate={pubDate => onUploads(uploads.map(item => item.id === file.id ? { ...item, pubDate } : item))}
            onRemove={() => onUploads(uploads.filter(item => item.id !== file.id))} />)}
        </ul>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
        <p className="text-sm text-muted-foreground" aria-live="polite">{numbers.trim() ? "请先添加或清空待提交的公开号" : total ? `已指定 ${total} 篇文献` : "至少需要一篇对比文献"}</p>
        <Button size="lg" className="max-sm:w-full" disabled={busy || !hasEnough} onClick={() => onSubmit(publications.map(item => patentNumberForAnalysis(item.docNumber, item.kind) || item.docNumber))}>
          {busy ? <Loader2 className="animate-spin" /> : null}生成检索报告
        </Button>
      </div>
    </section>
  );
}
