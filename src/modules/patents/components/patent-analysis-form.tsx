"use client";

import { useMemo, useRef, useState } from "react";
import {
  FileScan,
  FileUp,
  Hash,
  Loader2,
  Paperclip,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/utils";
import { MAX_PATENT_UPLOAD_BYTES } from "../contracts/upload-limits";
import { splitPatentAnalysisInput } from "../domain/analysis-input";

const sources = [
  { id: "numbers", icon: Hash, label: "输入公开号" },
  { id: "files", icon: FileUp, label: "上传文件" },
] as const;

export type AnalysisInput = { customFocus: string } & (
  | { source: "numbers"; numbers: string[] }
  | { source: "files"; files: File[] }
);

const editorClass =
  "w-full resize-y rounded-xl border-input/60 bg-transparent px-3.5 py-3 text-base leading-7 shadow-none focus-visible:ring-2 focus-visible:ring-ring/15 sm:px-4 md:text-[15px] dark:bg-transparent";
const sourceHeight = "min-h-40";

const isDocument = (file: File) => /\.(doc|docx|pdf)$/i.test(file.name);

function PatentFilePicker({
  files,
  onChange,
  disabled,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  disabled: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const addFiles = (candidates: File[]) => {
    if (disabled) return;
    const accepted = candidates.filter((file) => {
      if (!/\.(doc|docx|pdf|png|jpe?g)$/i.test(file.name)) {
        toast.error(
          `${file.name} 格式不支持，请上传 DOC、DOCX、PDF、PNG 或 JPEG`,
        );
        return false;
      }
      if (!file.size || file.size > MAX_PATENT_UPLOAD_BYTES) {
        toast.error(`${file.name} 内容为空或超过 20MB，请检查文件`);
        return false;
      }
      return true;
    });
    const next = [...files, ...accepted];
    if (
      next.reduce((total, file) => total + file.size, 0) >
      MAX_PATENT_UPLOAD_BYTES
    ) {
      toast.error("全部文件合计不得超过 20MB");
      return;
    }
    const documents = next.filter(isDocument).length;
    const figures = next.length - documents;
    if (documents > 10 || figures > 10) {
      toast.error("一次最多上传 10 份专利文献和 10 张补充附图");
      return;
    }
    if (documents > 1 && figures > 0) {
      toast.error(
        "多份文献请使用 DOCX 内嵌附图。单独上传的附图只能与一份文献一起解析。",
      );
      return;
    }
    onChange(next);
  };

  return (
    <div
      className={cn(
        sourceHeight,
        "flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed p-2 text-center @min-[25rem]/analysis:gap-2 @min-[25rem]/analysis:p-3",
        dragging ? "border-primary bg-accent" : "border-input/70 bg-muted/25",
      )}
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        addFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {files.length ? (
        <ul
          aria-label="已选文件"
          className="flex max-h-36 w-full flex-wrap justify-center gap-2 overflow-y-auto p-1"
        >
          {files.map((file, index) => (
            <li
              key={`${file.name}-${index}`}
              className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg bg-muted pl-3 pr-1 text-sm"
            >
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
              <button
                type="button"
                aria-label={`移除 ${file.name}`}
                disabled={disabled}
                onClick={() => onChange(files.filter((_, i) => i !== index))}
                className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-primary/10"
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm font-medium @min-[25rem]/analysis:text-base">
          将专利文献或图片拖到这里
        </p>
      )}
      <p
        className="text-xs leading-5 text-muted-foreground @min-[30rem]/analysis:text-sm"
        id="analysis-upload-hint"
      >
        DOC、DOCX、PDF、PNG 或 JPEG，合计不超过 20&nbsp;MB。
        <br />
        最多 10 份文献或 10 张图片，图片可与单份文献一起上传。
      </p>
      <Button
        type="button"
        variant="outline"
        className="@max-[25rem]/analysis:h-8"
        disabled={disabled}
        aria-describedby="analysis-upload-hint"
        onClick={() => fileInput.current?.click()}
      >
        <Paperclip aria-hidden />
        {files.length ? "继续添加" : "选择文件"}
      </Button>
      <input
        ref={fileInput}
        type="file"
        aria-label="上传专利文献或图片"
        accept=".doc,.docx,.pdf,.png,.jpg,.jpeg,application/msword"
        multiple
        className="hidden"
        disabled={disabled}
        onChange={(event) => {
          addFiles(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />
    </div>
  );
}

export function PatentAnalysisForm({
  initialInput,
  busy,
  cancelling,
  onCancel,
  onSubmit,
}: {
  initialInput?: AnalysisInput;
  busy: boolean;
  cancelling: boolean;
  onCancel?: () => void;
  onSubmit: (input: AnalysisInput) => void;
}) {
  const [source, setSource] = useState<AnalysisInput["source"]>(
    initialInput?.source ?? "numbers",
  );
  const [numberText, setNumberText] = useState(
    initialInput?.source === "numbers" ? initialInput.numbers.join("\n") : "",
  );
  const [files, setFiles] = useState<File[]>(
    initialInput?.source === "files" ? initialInput.files : [],
  );
  const [requirements, setRequirements] = useState(
    initialInput?.customFocus ?? "",
  );
  const [numbersTouched, setNumbersTouched] = useState(false);
  const byNumber = source === "numbers";
  const disabled = busy || cancelling;
  const { numbers, customFocus: unrecognized } = useMemo(
    () => splitPatentAnalysisInput(numberText.normalize("NFKC")),
    [numberText],
  );
  const hasInput = byNumber ? !!numberText : files.length > 0;
  const validNumbers =
    numbers.length > 0 && numbers.length <= 10 && !unrecognized;
  const ready = !disabled && (byNumber ? validNumbers : files.length > 0);
  let issue = "";
  if (byNumber) {
    if (numbers.length > 10) issue = "一次最多解析 10 个公开号。";
    else if (numbersTouched && numberText.trim() && !validNumbers)
      issue =
        "请检查公开号格式，例如 CN224582269U。解析和对比要求请填写在下方。";
  }

  return (
    <form
      data-edit-container
      aria-label="专利解析"
      aria-busy={busy}
      className="input-surface @container/analysis space-y-5 rounded-2xl border bg-card p-3 shadow-sm sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        const customFocus = requirements.trim();
        onSubmit(
          byNumber
            ? { source: "numbers", numbers, customFocus }
            : { source: "files", files, customFocus },
        );
      }}
    >
      <div className="space-y-3">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-1">
          <div
            role="group"
            aria-label="选择解析来源"
            className="inline-flex gap-1"
          >
            {sources.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                disabled={disabled}
                aria-pressed={source === id}
                onClick={() => setSource(id)}
                className="inline-flex min-h-9 items-center gap-2 whitespace-nowrap rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-accent aria-pressed:text-primary @min-[24rem]/analysis:px-3"
              >
                <Icon
                  className="hidden size-4 @min-[18rem]/analysis:block"
                  aria-hidden
                />
                {label}
              </button>
            ))}
          </div>
          <span
            id="analysis-source-count"
            className="text-xs tabular-nums text-muted-foreground"
            aria-live="polite"
          >
            {byNumber ? (
              <>
                {numbers.length} / 10
                <span className="@max-[20rem]/analysis:sr-only"> 个公开号</span>
              </>
            ) : (
              <>
                <span className="@max-[18rem]/analysis:sr-only">已选 </span>
                {files.length} 个文件
              </>
            )}
          </span>
        </div>
        {byNumber ? (
          <Textarea
            aria-label="专利公开号"
            aria-invalid={!!issue}
            aria-describedby={
              issue
                ? "analysis-source-count analysis-issue"
                : "analysis-source-count"
            }
            value={numberText}
            disabled={disabled}
            maxLength={2500}
            onChange={(event) => {
              setNumbersTouched(false);
              setNumberText(event.target.value);
            }}
            onBlur={() => setNumbersTouched(true)}
            placeholder="输入公开号，例如 CN224582269U。多个号码用空格、逗号或换行分隔。"
            className={cn(editorClass, sourceHeight, "max-h-72")}
          />
        ) : (
          <PatentFilePicker
            files={files}
            onChange={setFiles}
            disabled={disabled}
          />
        )}
        {!byNumber && initialInput?.source === "files" && !files.length && (
          <p className="text-sm text-muted-foreground">
            如需重新解析历史文献，请重新选择文件。
          </p>
        )}
        {issue && (
          <p
            id="analysis-issue"
            role="alert"
            className="text-sm text-destructive"
          >
            {issue}
          </p>
        )}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <label
            htmlFor="analysis-requirements"
            className="text-sm font-medium sm:text-[15px] @max-[16rem]/analysis:text-xs"
          >
            解析和对比要求
            <span className="font-normal text-muted-foreground">（选填）</span>
          </label>
          <span
            id="analysis-requirements-count"
            className="text-xs tabular-nums text-muted-foreground"
          >
            {requirements.length} / 2,000
            <span className="@max-[16rem]/analysis:sr-only"> 字</span>
          </span>
        </div>
        <Textarea
          id="analysis-requirements"
          aria-describedby="analysis-requirements-count"
          value={requirements}
          disabled={disabled}
          maxLength={2000}
          onChange={(event) => setRequirements(event.target.value)}
          placeholder="例如，重点对比各篇专利的密封结构、材料选择和装配方式。"
          className={cn(editorClass, "min-h-28 max-h-64")}
        />
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <div
          data-edit-toolbar
          className="mr-auto flex h-8 w-[100px] @max-[21rem]/analysis:order-last @max-[21rem]/analysis:basis-full @max-[21rem]/analysis:empty:hidden"
        />
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg text-muted-foreground"
          disabled={disabled || (!hasInput && !requirements)}
          // 保持编辑焦点，避免失焦校验在点击完成前挤动按钮。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (byNumber) {
              setNumbersTouched(false);
              setNumberText("");
            } else setFiles([]);
            setRequirements("");
          }}
        >
          <Trash2 aria-hidden />
          清空
        </Button>
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="h-11 rounded-lg @max-[19rem]/analysis:flex-1"
            disabled={cancelling}
            onClick={onCancel}
          >
            <Loader2 className="animate-spin" aria-hidden />
            {cancelling ? "取消中…" : "取消解析"}
          </Button>
        ) : (
          <Button
            type="submit"
            size="lg"
            className="h-11 rounded-lg has-[>svg]:px-5 @max-[19rem]/analysis:flex-1"
            disabled={!ready}
          >
            {busy ? (
              <>
                <Loader2 className="animate-spin" aria-hidden />
                解析中…
              </>
            ) : (
              <>
                <FileScan aria-hidden />
                开始解析
              </>
            )}
          </Button>
        )}
      </div>
    </form>
  );
}
