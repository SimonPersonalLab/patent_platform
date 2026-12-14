import { operationSignal, assertOperationActive } from "@/infrastructure/operations/cancellation";
import { traceStage } from "@/infrastructure/observability/process-trace";

type Waiter = { grant: () => void; abort: () => void; signal?: AbortSignal };
let active = 0;
const waiting: Waiter[] = [];
const limit = () => {
  const value = Number(process.env.REPORT_MODEL_CONCURRENCY || 2);
  if (!Number.isInteger(value) || value < 1 || value > 8) throw new Error("REPORT_MODEL_CONCURRENCY 必须为 1–8");
  return value;
};
function drain() {
  while (waiting.length && active < limit()) {
    const next = waiting.shift()!;
    next.signal?.removeEventListener("abort", next.abort);
    active++;
    next.grant();
  }
}
/** 同一服务进程的不同窗口/报告共享容量；排队可取消，不占用模型请求时限。 */
export async function withClassificationModelSlot<T>(action: () => Promise<T>): Promise<T> {
  const capacity = limit();
  assertOperationActive();
  const signal = operationSignal();
  if (signal?.aborted) throw signal.reason;
  if (active < capacity && !waiting.length) active++;
  else await traceStage("report.classification.model_queue", () => new Promise<void>((resolve, reject) => {
    const waiter: Waiter = { grant: resolve, signal, abort: () => {
      const index = waiting.indexOf(waiter);
      if (index !== -1) waiting.splice(index, 1);
      reject(signal?.reason || new Error("模型排队已取消"));
    } };
    waiting.push(waiter);
    signal?.addEventListener("abort", waiter.abort, { once: true });
  }));
  try { assertOperationActive(); return await action(); }
  finally { active--; drain(); }
}
