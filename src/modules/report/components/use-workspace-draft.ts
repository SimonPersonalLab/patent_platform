"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { workspaceDraftSchema, type WorkspaceDraft } from "../domain/workspace-draft";

type PendingDraft = { conversationId: string; draft: WorkspaceDraft };
const backupKey = (id: string) => "report:unsaved:" + id;

// 大文件对应的草稿可能超过浏览器 keepalive 上限。仅在卸载前留一份未确认的内容，
// 重新打开并且服务端核验会话归属、版本一致后才恢复，避免覆盖其他标签页的更新。
export function recoverWorkspaceDraft(conversationId: string, revision: number) {
  try {
    const key = backupKey(conversationId);
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    sessionStorage.removeItem(key);
    const value = JSON.parse(raw);
    if (value.revision !== revision || value.expires < Date.now()) return;
    return workspaceDraftSchema.safeParse(value.draft).data;
  } catch { return undefined; }
}

// 各对话按顺序写入，只有最近一次输入需要排队。页面切换前可显式等待最后一次写入。
export function useWorkspaceDraft() {
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const makeSession = (revision = 0) => ({
    revision, pending: null as PendingDraft | null, sending: null as PendingDraft | null,
    last: "", writing: null as Promise<boolean> | null,
  });
  const session = useRef(makeSession());
  const flush = useCallback(async function flush(): Promise<boolean> {
    clearTimeout(timer.current);
    const current = session.current;
    if (current.writing) {
      if (!await current.writing) return false;
      if (current !== session.current) return true;
      return flush();
    }
    if (!current.pending) return true;
    const value = current.pending;
    current.pending = null;
    current.sending = value;
    const body = JSON.stringify({ ...value, revision: current.revision });
    current.writing = (async () => {
      try {
        const response = await fetch("/api/agent/reports/workspace", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body,
          keepalive: new Blob([body]).size < 60000, signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error((await response.json()).error);
        current.revision = (await response.json()).revision;
        if (!current.pending) {
          try { sessionStorage.removeItem(backupKey(value.conversationId)); } catch { /* 存储不可用时仍可正常保存到服务端 */ }
        }
        if (session.current === current) setError("");
        return true;
      } catch (cause) {
        current.pending ??= value;
        if (session.current === current) setError(cause instanceof Error && cause.message && !/fetch/i.test(cause.message)
          ? cause.message : "工作区草稿尚未保存，请重试。");
        return false;
      } finally { current.writing = null; current.sending = null; }
    })();
    return current.writing;
  }, []);
  useEffect(() => {
    const save = () => {
      const { pending, sending, revision } = session.current;
      const latest = pending ?? sending;
      if (latest) {
        try {
          sessionStorage.setItem(backupKey(latest.conversationId), JSON.stringify({
            revision, draft: latest.draft, expires: Date.now() + 15 * 60 * 1000,
          }));
        } catch { /* 存储不可用时继续尝试提交 */ }
      }
      void flush();
    };
    const hide = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hide);
      save();
    };
  }, [flush]);
  return useMemo(() => ({
    error, flush,
    reset(revision: number, saved?: WorkspaceDraft) {
      clearTimeout(timer.current);
      session.current = makeSession(revision);
      if (saved) session.current.last = JSON.stringify(saved);
      setError("");
    },
    schedule(conversationId: string, draft: WorkspaceDraft) {
      const current = session.current;
      const fingerprint = JSON.stringify(draft);
      if (current.last === fingerprint) return;
      current.last = fingerprint;
      current.pending = { conversationId, draft };
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 350);
    },
  }), [error, flush]);
}
