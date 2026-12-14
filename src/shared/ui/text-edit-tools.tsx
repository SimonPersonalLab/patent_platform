"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, Copy, Undo2 } from "lucide-react";
import { toast } from "./sonner";

type Field = HTMLInputElement | HTMLTextAreaElement;
type Snapshot = { value: string; start: number; end: number };
type History = { last: Snapshot; stack: Snapshot[] };

function textField(el: EventTarget | null): el is Field {
  return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement &&
    ["text", "search", "email", "url", "tel"].includes(el.type)) && !el.disabled;
}

function snapshot(el: Field): Snapshot {
  return { value: el.value, start: el.selectionStart ?? 0, end: el.selectionEnd ?? el.value.length };
}

// 使用原生 setter 让受控表单与普通输入接收同一条 input 事件。
function replaceValue(el: Field, next: Snapshot) {
  const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, next.value);
  if (el.selectionStart !== null) el.setSelectionRange(next.start, next.end);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

export function TextEditTools() {
  const toolbar = useRef<HTMLDivElement>(null);
  const histories = useRef(new WeakMap<Field, History>());
  const [field, setField] = useState<Field | null>(null);
  const [canCopy, setCanCopy] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const focus = () => {
      const el = document.activeElement;
      if (toolbar.current?.contains(el)) return;
      setField(textField(el) ? el : null);
      if (!textField(el)) return;
      const previous = histories.current.get(el);
      if (!previous || previous.last.value !== el.value) {
        histories.current.set(el, { last: snapshot(el), stack: [] });
      }
      setCanCopy(Boolean(el.value));
      setCanUndo(Boolean(histories.current.get(el)?.stack.length));
    };
    const blur = () => queueMicrotask(focus);
    const remember = (event: Event) => {
      const el = event.target;
      if (!textField(el)) return;
      const history = histories.current.get(el);
      if (!history) return;
      if (event.type === "beforeinput") {
        if (history.last.value !== el.value) history.stack = [];
      } else if (history.last.value !== el.value) {
        if ((event as InputEvent).inputType === "historyUndo") history.stack.pop();
        else {
          history.stack.push(history.last);
          if (history.stack.length > 30) history.stack.shift();
        }
      }
      history.last = snapshot(el);
      setCanCopy(Boolean(el.value));
      setCanUndo(history.stack.length > 0);
    };
    focus();
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    document.addEventListener("beforeinput", remember, true);
    document.addEventListener("input", remember, true);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      document.removeEventListener("beforeinput", remember, true);
      document.removeEventListener("input", remember, true);
    };
  }, []);

  const slot = field?.closest("[data-edit-container]")?.querySelector<HTMLElement>("[data-edit-toolbar]");
  const dialog = field?.closest<HTMLElement>('[role="dialog"]');
  useEffect(() => {
    if (!field || slot) return;
    const place = () => {
      const rect = field.getBoundingClientRect();
      if (!rect.width || rect.bottom <= 0 || rect.top >= window.innerHeight || field.disabled) return setPosition(null);
      const bounds = dialog?.getBoundingClientRect();
      const x = Math.max(64, Math.min(window.innerWidth - 64, rect.left + rect.width / 2));
      const y = rect.top >= (bounds?.top ?? 0) + 44 ? rect.top - 42 : Math.min(window.innerHeight - 44, rect.bottom + 4);
      setPosition({
        left: x - (bounds?.left ?? 0) + (dialog?.scrollLeft ?? 0),
        top: y - (bounds?.top ?? 0) + (dialog?.scrollTop ?? 0),
      });
    };
    const resize = new ResizeObserver(place);
    resize.observe(field);
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [field, dialog, slot]);

  if (!field || (!slot && !position)) return null;
  const copy = async () => {
    const { value, start, end } = snapshot(field);
    try {
      await navigator.clipboard.writeText(value.slice(start, end) || value);
      toast.success("已复制");
    } catch { toast.error("无法访问剪贴板，请选中文本后使用 Ctrl/Cmd + C 复制"); }
  };
  const paste = async () => {
    const { start, end, value } = snapshot(field);
    let text: string;
    try { text = await navigator.clipboard.readText(); }
    catch { toast.error("无法读取剪贴板，请使用 Ctrl/Cmd + V 粘贴"); return; }
    if (!text || !field.isConnected || field.disabled || field.readOnly || field.value !== value ||
      (field !== document.activeElement && !toolbar.current?.contains(document.activeElement))) return;
    if (field instanceof HTMLInputElement) text = text.replace(/[\r\n]+/g, " ");
    const next = value.slice(0, start) + text + value.slice(end);
    if (field.maxLength >= 0 && next.length > field.maxLength) {
      toast.warning(`粘贴后超过 ${field.maxLength} 字限制，请缩短内容`);
      return;
    }
    field.focus();
    const history = histories.current.get(field);
    if (history) history.last = { value, start, end };
    replaceValue(field, { value: next, start: start + text.length, end: start + text.length });
  };
  const undo = () => {
    const history = histories.current.get(field);
    if (!history) return;
    if (history.last.value !== field.value) history.stack = [];
    const previous = history.stack.pop();
    if (previous) {
      field.focus();
      history.last = previous;
      replaceValue(field, previous);
    }
    setCanUndo(history.stack.length > 0);
  };
  const actions = [
    { label: "复制文本", Icon: Copy, action: copy, disabled: !canCopy },
    ...(field.readOnly ? [] : [
      { label: "粘贴文本", Icon: ClipboardPaste, action: paste, disabled: false },
      { label: "撤销编辑", Icon: Undo2, action: undo, disabled: !canUndo },
    ]),
  ];
  return createPortal(
    <div ref={toolbar} role="group" aria-label="文本编辑工具"
      onMouseDown={e => e.preventDefault()}
      className={slot ? "inline-flex items-center gap-0.5 text-muted-foreground" :
        "pointer-events-auto z-[90] flex -translate-x-1/2 gap-0.5 rounded-lg border bg-popover p-0.5 text-muted-foreground shadow-sm"}
      style={slot ? undefined : { position: dialog ? "absolute" : "fixed", ...position }}>
      {actions.map(({ label, Icon, action, disabled }) => (
        <button type="button" key={label} title={label} aria-label={label} disabled={disabled} onClick={action}
          className="grid size-8 place-items-center rounded-md hover:bg-accent hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
          <Icon className="size-4" aria-hidden="true" />
        </button>
      ))}
    </div>, slot || dialog || document.body,
  );
}
