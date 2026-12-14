import type { ClipboardEvent } from "react";
import { reflowDisclosureProse } from "../domain/prose-layout";

export function pasteDisclosureProse(event: ClipboardEvent<HTMLTextAreaElement>, update: (value: string) => void) {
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
