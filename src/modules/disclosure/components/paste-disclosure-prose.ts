import type { ClipboardEvent } from "react";
import { toast } from "@/shared/ui/sonner";
import type { ClipboardRows } from "../contracts";
import { reflowDisclosureProse } from "../domain/prose-layout";
import { readClipboardTable } from "./read-clipboard-table";

export function pasteDisclosureProse(
  event: ClipboardEvent<HTMLTextAreaElement>,
  update: (value: string) => void,
  onPasteTable?: (rows: ClipboardRows) => void,
) {
  if (onPasteTable) {
    try {
      const rows = readClipboardTable(event.clipboardData);
      if (rows) {
        event.preventDefault();
        onPasteTable(rows);
        return;
      }
    } catch (error) {
      event.preventDefault();
      toast.error(error instanceof Error ? error.message : "表格无法读取，请复制完整的表格。");
      return;
    }
  }
  const pasted = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
  const formatted = reflowDisclosureProse(pasted, true).text;
  if (formatted === pasted) return;

  event.preventDefault();
  const field = event.currentTarget;
  const { selectionStart, selectionEnd, value, maxLength } = field;
  const available = maxLength < 0 ? formatted.length : Math.max(0, maxLength - value.length + selectionEnd - selectionStart);
  const insertion = formatted.slice(0, available);
  if (!insertion) return;
  const next = value.slice(0, selectionStart) + insertion + value.slice(selectionEnd);
  const cursor = selectionStart + insertion.length;
  update(next);
  requestAnimationFrame(() => {
    if (field === document.activeElement && field.value === next) field.setSelectionRange(cursor, cursor);
  });
}
