import { AsyncLocalStorage } from "node:async_hooks";
import { assertOperationActive, markOperationProgress } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";

export type ClassificationProgress = { phase: "evidence" | "combination" | "decide" | "verify"; completed: number; total: number; failed: number };
const handlers = new AsyncLocalStorage<(progress: ClassificationProgress) => Promise<void>>();
export const withClassificationProgress = <T,>(handler: (progress: ClassificationProgress) => Promise<void>, action: () => Promise<T>) => handlers.run(handler, action);
export async function reportClassificationProgress(progress: ClassificationProgress) {
  assertOperationActive();
  markOperationProgress();
  try { await handlers.getStore()?.(progress); }
  catch (error) { assertOperationActive(); recordProcessError("report.classification.progress", error); }
}
