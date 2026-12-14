"use client";
import { useEffect, useRef, useState } from "react";
import type { ReportEvaluationDraftData } from "../domain/evaluation-confirmation";
import {
  createEvaluationDraftSaver,
  type DraftSaveStatus,
} from "../client/evaluation-draft-saver";

export function useEvaluationDraft(
  reportId: string | undefined,
  enabled: boolean,
) {
  const [status, setStatus] = useState<DraftSaveStatus | "">("");
  const currentId = useRef(reportId);
  currentId.current = reportId;
  const mounted = useRef(true);
  const pending = useRef<{
    id: string;
    draft: ReportEvaluationDraftData;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saver = useRef<ReturnType<typeof createEvaluationDraftSaver> | null>(
    null,
  );
  const last = useRef<Promise<boolean>>(Promise.resolve(true));
  if (!saver.current)
    saver.current = createEvaluationDraftSaver(
      async (id, draft) => {
        const response = await fetch(
          `/api/agent/reports/${id}/evaluation-draft`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draft),
            keepalive: true,
            signal: AbortSignal.timeout(15000),
          },
        );
        if (!response.ok) throw new Error("草稿保存失败");
      },
      (id, value) => {
        if (
          mounted.current &&
          currentId.current === id &&
          !(pending.current?.id === id && value !== "saving")
        )
          setStatus(value);
      },
    );
  const flush = () => {
    clearTimeout(timer.current);
    const value = pending.current;
    pending.current = null;
    if (value) last.current = saver.current!(value.id, value.draft);
    return last.current;
  };
  useEffect(() => {
    setStatus("");
    return () => {
      void flush();
    };
  }, [reportId, enabled]);
  useEffect(() => {
    mounted.current = true;
    const hide = () => {
      void flush();
    };
    window.addEventListener("pagehide", hide);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", hide);
      void flush();
    };
  }, []);
  return {
    status,
    flush,
    save(draft: ReportEvaluationDraftData) {
      if (!reportId || !enabled) return;
      pending.current = { id: reportId, draft: { ...draft } };
      setStatus("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void flush();
      }, 650);
    },
  };
}
