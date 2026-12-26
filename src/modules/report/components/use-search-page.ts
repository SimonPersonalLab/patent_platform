"use client";

import { useEffect, useState } from "react";
import type { ResultPage } from "@/modules/patent-search/contracts/exploration";
import type { ReportWorkflowContext } from "../contracts";
import type { ResultView } from "../domain/workspace-draft";

type Result = NonNullable<ReportWorkflowContext["searchResult"]>;
type Page = Pick<Result, "items" | "total"> & { next?: ResultPage["cursor"] };

export function useSearchPage(taskId: string | undefined, result: Result | undefined, view: ResultView, routes?: string[]) {
  const [loaded, setLoaded] = useState<{ key: string; page?: Page; error?: string }>();
  const [retry, setRetry] = useState(0);
  const cursor = view.page > 1 ? view.cursors?.[view.page - 2] : undefined;
  const channel = view.channel === "all" ? undefined : view.channel;
  const filter = view.filter.trim();
  const enabled = !!taskId && !!result?.exploration && !view.onlySelected;
  const layer = view.resultFilter?.layer ?? (view.against ? "all" : undefined);
  const remote = enabled && !!(view.against || cursor || channel || filter || routes?.length || layer && layer !== "main");
  const body = JSON.stringify({ cursor, filter, channel, routes, layer, against: view.against });
  const key = taskId + "/" + body + "/" + retry;
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/agent/reports/" + taskId + "/results", {
          method: "POST", headers: { "Content-Type": "application/json" }, body, signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "结果读取失败");
        if (!controller.signal.aborted) setLoaded({ key, page: data });
      } catch (error) {
        if (!controller.signal.aborted) setLoaded({ key, error: error instanceof Error ? error.message : "结果读取失败" });
      }
    }, filter && !cursor ? 260 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [remote, body, key, taskId, filter, cursor]);
  const current = loaded?.key === key ? loaded : undefined;
  const page = remote ? current?.page : enabled && result ? { items: result.items, next: result.exploration?.next, total: result.total } : undefined;
  return { enabled, page, loading: remote && !current, error: remote && current?.error, retry: () => setRetry(n => n + 1) };
}
