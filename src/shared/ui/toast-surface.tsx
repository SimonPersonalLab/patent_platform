"use client";

import { Children, isValidElement, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { toast } from "sonner";

const NOTICE_DURATION_MS = 2400;

function Notice({ id, children }: { id: string | number; children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);

  // Sonner 默认会暂停整列。每条提醒独立计时，鼠标移开后只走完剩余时间。
  useEffect(() => {
    const node = surface.current?.closest<HTMLElement>("[data-sonner-toast]") ?? surface.current;
    if (!node) return;
    let remaining = NOTICE_DURATION_MS;
    let started = 0;
    let timer: number | undefined;
    let hovered = node.matches(":hover") && window.matchMedia("(any-hover: hover)").matches;
    const sync = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        remaining -= performance.now() - started;
        timer = undefined;
      }
      if (hovered || (node.contains(document.activeElement) && document.activeElement?.matches(":focus-visible"))) return;
      started = performance.now();
      timer = window.setTimeout(() => toast.dismiss(id), remaining);
    };
    const pointer = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      hovered = event.type === "pointerenter";
      sync();
    };
    node.addEventListener("pointerenter", pointer);
    node.addEventListener("pointerleave", pointer);
    node.addEventListener("focusin", sync);
    node.addEventListener("focusout", sync);
    sync();
    return () => {
      window.clearTimeout(timer);
      node.removeEventListener("pointerenter", pointer);
      node.removeEventListener("pointerleave", pointer);
      node.removeEventListener("focusin", sync);
      node.removeEventListener("focusout", sync);
    };
  }, [id, children]);

  return (
    <div ref={surface} className="pointer-events-auto relative w-full rounded-lg bg-card shadow-md">
      {children}
      <button type="button" aria-label="关闭提醒" onClick={() => toast.dismiss(id)}
        className="absolute right-1.5 top-1.5 grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

export function showNotice(content: ReactNode, dedupeKey?: string) {
  return toast.custom(id => <Notice id={id}>{content}</Notice>, {
    ...(dedupeKey && { id: dedupeKey }),
    // 退出动画由 Sonner 负责，关闭时机由 Notice 单独控制。
    duration: Infinity, closeButton: false, className: "w-full",
  });
}

// 只在提示正文变化时重新提醒，避免一次输入或重绘反复弹出同一条消息。
function noticeText(nodes: ReactNode): string {
  return Children.toArray(nodes).map(node => isValidElement<{ children?: ReactNode }>(node)
    ? noticeText(node.props.children) : String(node)).join("");
}

const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

export function ToastSlot({ children }: { children: ReactNode }) {
  const marker = useRef<HTMLDivElement>(null);
  const mounted = useSyncExternalStore(subscribe, onClient, onServer);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const text = noticeText(children);
  useEffect(() => {
    const element = marker.current;
    if (!element) return;
    let id: ReturnType<typeof showNotice> | undefined;
    const clear = () => {
      if (id !== undefined) toast.dismiss(id);
      id = undefined;
    };
    const sync = () => {
      if (element.parentElement?.closest("[hidden]")) clear();
      else if (id === undefined) {
        // 旧提示会在退出动画后卸载，不能清掉已接替它的新提示。
        let attached: HTMLDivElement | null = null;
        id = showNotice(<div ref={node => {
          if (node) {
            attached = node;
            setHost(node);
          } else {
            setHost(current => current === attached ? null : current);
          }
        }} />);
      }
    };
    const observer = new MutationObserver(sync);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { attributes: true, attributeFilter: ["hidden"] });
    }
    const timer = window.setTimeout(sync, 0);
    return () => { clearTimeout(timer); observer.disconnect(); clear(); };
  }, [text]);
  // 提醒淡出后，保留表单 aria-describedby 引用的文字，直到校验通过。
  const descriptionId = mounted && !host && isValidElement<{ id?: string }>(children) ? children.props.id : undefined;
  return <>
    <div hidden ref={marker} id={descriptionId}>{!mounted ? children : descriptionId ? text : null}</div>
    {host && createPortal(children, host)}
  </>;
}
