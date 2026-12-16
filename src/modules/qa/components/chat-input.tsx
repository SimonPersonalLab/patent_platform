"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useRef, useState } from "react";
import {
  ClipboardPenLine,
  FileBarChart,
  FileScan,
  FileSearch,
  Search,
  Send,
  Paperclip,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/shared/ui/button";

export type ChatInputMode =
  | "qa"
  | "search"
  | "analysis"
  | "search_formula"
  | "disclosure"
  | "report";

const modeLabels = {
  search: "专利检索",
  analysis: "专利解析",
  search_formula: "专利检索式生成",
  disclosure: "专利交底书",
  report: "专利检索报告",
};
const modeIcons = {
  search: Search,
  analysis: FileScan,
  search_formula: FileSearch,
  disclosure: ClipboardPenLine,
  report: FileBarChart,
};

export function ChatInput({
  onSend,
  onStop,
  mode,
  disabled = false,
  value,
  onValueChange,
  onSelectDisclosure,
  onExitDisclosure,
  onSelectReport,
  onExitReport,
  onSelectAnalysis,
  onExitMode,
  onUpload,
  onUploadFiles,
  attachmentNames = [],
  onRemoveAttachment,
  onStartAttachments,
  reportFileName,
  onStartReport,
  onOptimize,
  optimizeDisabled = false,
  className = "",
}: {
  onSend: (message: string) => void;
  onStop?: () => void;
  mode: ChatInputMode;
  disabled?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  onSelectDisclosure?: () => void;
  onExitDisclosure?: () => void;
  onSelectReport?: () => void;
  onExitReport?: () => void;
  onSelectAnalysis?: () => void;
  onExitMode?: () => void;
  onUpload?: (file: File) => void;
  onUploadFiles?: (files: File[]) => void;
  attachmentNames?: string[];
  onRemoveAttachment?: (index: number) => void;
  onStartAttachments?: () => void;
  reportFileName?: string;
  onStartReport?: () => void;
  onOptimize?: () => void;
  optimizeDisabled?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const message = value ?? draft;
  const setMessage = (next: string) =>
    onValueChange ? onValueChange(next) : setDraft(next);
  const disclosure = mode === "disclosure";
  const report = mode === "report";
  const fileMode = mode === "analysis" || mode === "search_formula";
  const guidedMode = mode !== "qa";
  const ModeIcon = mode === "qa" ? null : modeIcons[mode];
  const exitMode = disclosure
    ? onExitDisclosure
    : report
      ? onExitReport
      : onExitMode;
  const send = () => {
    if (fileMode) {
      if (!disabled && attachmentNames.length) onStartAttachments?.();
      return;
    }
    if (report) {
      if (!disabled && reportFileName) onStartReport?.();
      return;
    }
    if (message.trim() && !disabled) {
      onSend(message.trim());
      if (value === undefined) setDraft("");
    }
  };

  return (
    <div
      className={`studio-composer shrink-0 pb-4 sm:pb-6 ${guidedMode ? "mx-auto w-full max-w-3xl px-4" : "studio-chat-column"} ${className}`}
      data-chat-composer={mode}
    >
      <div
        className={`studio-composer-surface rounded-2xl border bg-card shadow-sm transition-[border-color,box-shadow] focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-primary/10 ${guidedMode ? "border-primary/30" : ""}`}
      >
        <textarea
          aria-label={
            disclosure
              ? "交底书补充材料"
              : report
                ? "专利检索报告交底书"
                : fileMode
                  ? "已上传材料"
                  : mode === "search"
                    ? "检索主题或关键词"
                    : "专利问题"
          }
          value={
            report
              ? reportFileName || ""
              : fileMode
                ? attachmentNames.join("\n")
                : message
          }
          disabled={disabled}
          readOnly={report || fileMode}
          maxLength={disclosure ? 20000 : undefined}
          onChange={(event) => {
            if (!report && !fileMode) setMessage(event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (disclosure ? event.ctrlKey || event.metaKey : !event.shiftKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={
            disclosure
              ? "补充交底书内容，或上传材料…"
              : report
                ? "上传用于生成检索报告的 DOCX 专利交底书…"
                : mode === "analysis"
                  ? "上传专利文献或 PNG / JPEG 图片…"
                  : mode === "search_formula"
                    ? "上传 DOCX / TXT 专利交底书，生成检索式…"
                    : mode === "search"
                      ? "描述要检索的技术主题或关键词…"
                      : "向专利助手提问…"
          }
          className="max-h-40 min-h-20 w-full resize-none rounded-t-2xl bg-transparent p-4 text-base leading-7 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
        <div className="studio-composer-tools flex flex-wrap items-center justify-between gap-2 px-3 pb-3">
          {guidedMode ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1 min-[430px]:gap-2">
              <span
                title={modeLabels[mode]}
                className="inline-flex min-h-8 items-center gap-1 rounded-full bg-primary/10 ps-2 pe-1 text-xs font-medium text-primary sm:gap-1.5 sm:text-sm"
              >
                {ModeIcon && <ModeIcon className="size-4" aria-hidden="true" />}
                <span className="hidden min-[400px]:inline">
                  {modeLabels[mode]}
                </span>
                <span className="min-[400px]:hidden">
                  {mode === "search_formula"
                    ? "检索式"
                    : mode === "analysis"
                      ? "解析"
                      : mode === "search"
                        ? "检索"
                        : disclosure
                          ? "交底书"
                          : "检索报告"}
                </span>
                {exitMode && (
                  <button
                    type="button"
                    aria-label={`退出${modeLabels[mode]}模式`}
                    title="返回对话"
                    className="flex size-7 min-[360px]:size-8 shrink-0 items-center justify-center rounded-full hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    disabled={disabled}
                    onClick={exitMode}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </span>
              {disclosure && onOptimize && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="px-1.5 text-primary has-[>svg]:px-1.5 min-[460px]:px-2 min-[460px]:has-[>svg]:px-2"
                  aria-label="总体优化"
                  disabled={disabled || optimizeDisabled}
                  onClick={onOptimize}
                >
                  <Sparkles aria-hidden="true" />
                  <span className="hidden min-[800px]:inline">总体优化</span>
                  <span className="hidden min-[460px]:inline min-[800px]:hidden">
                    优化
                  </span>
                </Button>
              )}
              {(onUpload || onUploadFiles) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="px-1.5 text-muted-foreground has-[>svg]:px-1.5 min-[460px]:px-2 min-[460px]:has-[>svg]:px-2"
                  aria-label="上传文件 / 图片"
                  disabled={disabled}
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip aria-hidden="true" />
                  <span className="hidden min-[1024px]:inline">
                    {report ? "上传交底书" : "上传文件 / 图片"}
                  </span>
                  <span className="hidden min-[460px]:inline min-[1024px]:hidden">
                    上传
                  </span>
                </Button>
              )}
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept={
                  report
                    ? ".docx"
                    : mode === "search_formula"
                      ? ".docx,.txt"
                      : ".docx,.pdf,.png,.jpg,.jpeg"
                }
                multiple={mode === "analysis"}
                onChange={(event) => {
                  const files = Array.from(event.target.files || []);
                  if (onUploadFiles) onUploadFiles(files);
                  else if (files[0]) onUpload?.(files[0]);
                  event.target.value = "";
                }}
              />
            </div>
          ) : (
            <nav aria-label="专业功能" className="flex min-w-0 flex-wrap gap-2">
              <WorkspaceButton
                disabled={disabled}
                onClick={onSelectReport}
                label="检索报告"
                description="生成检索式，检索并勾选专利，再生成报告"
              >
                <FileBarChart className="h-4 w-4" />
              </WorkspaceButton>
              <WorkspaceButton
                disabled={disabled}
                onClick={onSelectAnalysis}
                label="专利解析"
              >
                <FileScan className="h-4 w-4" />
              </WorkspaceButton>
              <WorkspaceButton
                disabled={disabled}
                onClick={onSelectDisclosure}
                label="专利交底书"
              >
                <ClipboardPenLine className="h-4 w-4" />
              </WorkspaceButton>
            </nav>
          )}
          {onStop ? (
          <Button type="button" size="sm" className="ms-auto shrink-0" onClick={onStop} aria-label="停止生成">
            停止生成
          </Button>
          ) : <Button
            type="button"
            size="sm"
            aria-label={report ? "开始生成检索报告" : "发送"}
            className="ms-auto min-h-10 min-w-10 shrink-0 gap-2 px-3"
            disabled={
              disabled ||
              (report
                ? !reportFileName
                : fileMode
                  ? !attachmentNames.length
                  : !message.trim())
            }
            onClick={send}
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">
              {report ? "开始生成" : "发送"}
            </span>
          </Button>}
        </div>
        {fileMode && onRemoveAttachment && attachmentNames.length > 0 && (
          <ul className="flex flex-wrap gap-2 border-t px-4 py-3">
            {attachmentNames.map((name, index) => (
              <li
                key={`${name}-${index}`}
                className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-2 text-xs"
              >
                <span className="truncate" title={name}>
                  {name}
                </span>
                <button
                  type="button"
                  aria-label={`移除 ${name}`}
                  disabled={disabled}
                  onClick={() => onRemoveAttachment(index)}
                  className="flex size-8 shrink-0 items-center justify-center rounded hover:bg-primary/10"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {disabled && !guidedMode && (
        <AlertMessage className="mt-2">请等待当前处理完成，或先确认上方检索条件。</AlertMessage>
      )}
    </div>
  );
}

function WorkspaceButton({
  onClick,
  disabled,
  label,
  description,
  children,
}: {
  onClick?: () => void;
  disabled: boolean;
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={description}
      disabled={disabled}
      className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span aria-hidden="true" className="max-[480px]:hidden">{children}</span>
      {label}
    </button>
  );
}
