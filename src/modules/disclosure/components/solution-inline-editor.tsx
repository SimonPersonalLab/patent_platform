"use client";
import { Fragment, type ReactNode, type RefObject } from "react";
import { Textarea } from "@/shared/ui/textarea";
import type { ClipboardRows } from "../contracts";
import { pasteDisclosureProse } from "./paste-disclosure-prose";

/** 文字与附图共用同一正文顺序；图片保持独立资源，避免进入模型正文。 */
export function SolutionInlineEditor({ id, text, images, disabled, onEdit, onCursor, onPasteTable, renderImage, tailRef }: {
  id: string; text: string; images: Array<{ id: string; offset: number }>; disabled: boolean;
  onEdit: (start: number, end: number, value: string, followingImageId?: string) => void;
  onPasteTable: (rows: ClipboardRows) => void;
  onCursor: (offset: number) => void;
  renderImage: (id: string) => ReactNode;
  tailRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const ordered = [...images].sort((a, b) => a.offset - b.offset);
  let start = 0;
  const segments = ordered.map(image => { const item = { start, end: image.offset, image }; start = image.offset; return item; });
  return <div className="overflow-hidden rounded-lg border bg-background" aria-label="技术方案图文编辑区">
    {[...segments, { start, end: text.length, image: null }].map((segment, index) => <Fragment key={segment.image?.id || "tail"}>
      <Textarea ref={element => {
        if (!segment.image && tailRef) tailRef.current = element;
        if (element) {
          element.style.height = "auto";
          element.style.height = `${Math.max(64, element.scrollHeight)}px`;
        }
      }} id={index === 0 ? id : `${id}-${index}`} aria-label={`方案正文第${index + 1}部分`} value={text.slice(segment.start, segment.end)} disabled={disabled} maxLength={40000} onSelect={event => onCursor(segment.start + event.currentTarget.selectionStart)} onChange={event => onEdit(segment.start, segment.end, event.target.value, segment.image?.id)} onPaste={event => pasteDisclosureProse(event, value => onEdit(segment.start, segment.end, value, segment.image?.id), onPasteTable)} className="min-h-16 resize-y rounded-none border-0 bg-transparent text-sm leading-7 shadow-none focus-visible:ring-inset" />
      {segment.image && <div className="mx-auto max-w-3xl px-4 py-3">{renderImage(segment.image.id)}</div>}
    </Fragment>)}
  </div>;
}
