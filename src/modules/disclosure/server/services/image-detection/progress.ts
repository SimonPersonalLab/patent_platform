import { AsyncLocalStorage } from "node:async_hooks";
import type { DisclosureState } from "../../../contracts";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";

type Figure = DisclosureState["images"][number];
type Checkpoint = (image: Figure, phase: "running" | "done" | "failed" | "reused") => Promise<void>;
const storage = new AsyncLocalStorage<Checkpoint>();

export function withFigureProgress<T>(save: Checkpoint, action: () => Promise<T>) {
  return storage.run(save, action);
}

export async function reportFigure(...args: Parameters<Checkpoint>) {
  assertOperationActive();
  try {
    await storage.getStore()?.(...args);
  } catch (error) {
    // 进度写入暂时失败时仍由最终版本提交完整结果。
    recordProcessError("disclosure.figure_progress", error);
  }
  assertOperationActive();
}
