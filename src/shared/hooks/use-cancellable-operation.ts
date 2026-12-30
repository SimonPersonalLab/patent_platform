"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";

export const isOperationAbort = (error: unknown) =>
  // 浏览器 DOMException 或其他窗口的异常不一定是当前上下文的 Error 实例。
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  error.name === "AbortError";
export function useCancellableOperation() {
  const current = useRef<{ id: string; controller: AbortController } | null>(
    null,
  );
  const [cancelling, setCancelling] = useState(false);
  const begin = () => {
    const previous = current.current;
    if (previous) {
      previous.controller.abort();
      void fetch(`/api/agent/operations/${previous.id}/cancel`, {
        method: "POST",
        keepalive: true,
      }).catch(() => {});
    }
    const operation = {
      id: uuidv4(),
      controller: new AbortController(),
    };
    current.current = operation;
    return operation;
  };
  const finish = (operation: ReturnType<typeof begin>) => {
    if (current.current === operation) current.current = null;
  };
  const request = useCallback<typeof fetch>(async (input, init) => {
    const operation = current.current;
    operation?.controller.signal.throwIfAborted();
    const headers = new Headers(init?.headers);
    if (operation) headers.set("x-operation-id", operation.id);
    const signals = [
      operation?.controller.signal,
      init?.signal,
      AbortSignal.timeout(
        operation
          ? headers.get("x-patent-background") === "true"
            ? 310_000
            : headers.get("x-disclosure-action") === "true"
              ? 610_000
            : headers.get("x-report-mode") === "feature-semantic"
              ? 610_000
              : 190_000
          : 30_000,
      ),
    ].filter((signal): signal is AbortSignal => !!signal);
    const signal = AbortSignal.any(signals);
    let response: Response;
    try {
      response = await fetch(input, { ...init, headers, signal });
      signal.throwIfAborted();
    } catch (error) {
      if (operation && signal.aborted && signal.reason?.name === "TimeoutError") {
        operation.controller.abort(signal.reason);
        void fetch(`/api/agent/operations/${operation.id}/cancel`, {
          method: "POST", signal: AbortSignal.timeout(15_000),
        }).catch(() => {});
        throw new Error("本次处理等待超时，已请求停止，原文稿已保留。请确认任务已停止后重试。");
      }
      throw error;
    }
    operation?.controller.signal.throwIfAborted();
    return response;
  }, []);
  const cancel = async () => {
    const operation = current.current;
    if (!operation) return;
    setCancelling(true);
    operation.controller.abort();
    try {
      const response = await fetch(
        `/api/agent/operations/${operation.id}/cancel`,
        { method: "POST", signal: AbortSignal.timeout(15_000) },
      );
      if (!response.ok)
        throw new Error("取消请求未完成，请重试取消或刷新任务状态");
    } finally {
      setCancelling(false);
    }
  };
  useEffect(
    () => () => {
      const operation = current.current;
      if (operation) {
        current.current = null;
        operation.controller.abort();
        void fetch(`/api/agent/operations/${operation.id}/cancel`, {
          method: "POST",
          keepalive: true,
        }).catch(() => {});
      }
    },
    [],
  );
  return { begin, finish, request, cancel, cancelling };
}
