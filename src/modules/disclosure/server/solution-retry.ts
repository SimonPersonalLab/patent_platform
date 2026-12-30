import { setTimeout as wait } from "node:timers/promises";
import { disclosureActionTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { modelErrorStatus } from "@/infrastructure/ai/structured-output";
import { assertOperationActive, operationSignal } from "@/infrastructure/operations/cancellation";
import { withModelDeadline } from "./model-deadline";

/** 同一轮的所有分栏和附表共用截止时间，预留结果合并与保存时间。 */
export function solutionDeadline() {
  const budget = disclosureActionTimeoutMs("optimize-solution");
  return Date.now() + budget - Math.min(5000, Math.floor(budget / 10));
}

function retryDelay(error: unknown): number | undefined {
  const status = modelErrorStatus(error);
  if (status === 429) {
    let cause = error as { headers?: Headers | Record<string, string>; cause?: unknown };
    for (let i = 0; cause && i < 4; i++, cause = cause.cause as typeof cause) {
      const headers = cause.headers;
      const value = headers instanceof Headers ? headers.get("retry-after")
        : headers?.["retry-after"] ?? headers?.["Retry-After"];
      if (!value) continue;
      const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
      if (Number.isFinite(ms)) return Math.max(0, ms);
    }
    return 1000;
  }
  if (status) return [500, 502, 503, 504].includes(status) ? 350 : undefined;
  if (error instanceof Error && (
    ["SyntaxError", "OutputParserException", "ProblemDetectionValidationError", "ProblemDetectionGroundingError", "SolutionFormatError"].includes(error.name) ||
    /OUTPUT_PARSING_FAILURE|Invalid json output|Failed to parse JSON/i.test(error.message)
  )) return 0;
}

/** SDK 不隐式重试。只给暂时性故障、格式或引用错误一次重试，超时和取消立即停止。 */
export async function runSolutionModel<T>(
  invoke: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  deadline: number,
) {
  assertOperationActive();
  const remaining = Math.min(timeoutMs, deadline - Date.now());
  if (remaining <= 0) throw new DOMException("检测超时", "TimeoutError");
  const end = Date.now() + remaining;
  return withModelDeadline(async signal => {
    try {
      return await invoke(signal);
    } catch (error) {
      signal.throwIfAborted();
      const delay = retryDelay(error);
      if (delay === undefined || Date.now() + delay >= end) throw error;
      if (delay) await wait(delay, undefined, { signal });
      signal.throwIfAborted();
      return invoke(signal);
    }
  }, operationSignal() ?? new AbortController().signal, remaining);
}
