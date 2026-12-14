import { AsyncLocalStorage } from "node:async_hooks";

export class OperationCancelledError extends Error {
  readonly timeoutKind?: "overall" | "idle";
  readonly deadlineScope?: "overall" | "stage";
  constructor(public timedOut = false, timeoutKind: "overall" | "idle" = "overall") {
    super(timedOut ? "处理超时，已停止本次操作，可重试。" : "已取消本次操作");
    this.name = "OperationCancelledError";
    if (timedOut) { this.timeoutKind = timeoutKind; this.deadlineScope = timeoutKind === "idle" ? "stage" : "overall"; }
  }
}
type Operation = {
  controller: AbortController;
  cleanups: Array<() => Promise<unknown>>;
  cleaning?: Promise<void>;
  progress?: () => void;
};
const shared = globalThis as typeof globalThis & {
  __patentOperations?: Map<string, Operation>;
  __patentCancelledOperations?: Map<string, number>;
  __patentOperationContext?: AsyncLocalStorage<Operation>;
};
const operations = (shared.__patentOperations ||= new Map());
const cancelled = (shared.__patentCancelledOperations ||= new Map());
const context = (shared.__patentOperationContext ||=
  new AsyncLocalStorage<Operation>());
const keyFor = (owner: string, id: string) => `${owner}:${id}`;
export function operationSignal() {
  return context.getStore()?.controller.signal;
}
export function assertOperationActive() {
  operationSignal()?.throwIfAborted();
}
/** 仅由已完成的业务步骤续期；轮询、租约心跳和流式碎片不算阶段进展。 */
export function markOperationProgress() {
  const operation = context.getStore();
  operation?.controller.signal.throwIfAborted();
  operation?.progress?.();
}
export function bindOperationAlias(owner: string, id: string) {
  const operation = context.getStore();
  if (operation && !operation.controller.signal.aborted)
    operations.set(keyFor(owner, id), operation);
}
async function clean(operation: Operation) {
  operation.cleaning ||= (async () => {
    for (const cleanup of operation.cleanups) await cleanup();
  })();
  await operation.cleaning;
}
export async function onOperationCancel(cleanup: () => Promise<unknown>) {
  const operation = context.getStore();
  if (!operation) return;
  if (operation.controller.signal.aborted) {
    await cleanup();
    operation.controller.signal.throwIfAborted();
  }
  operation.cleanups.push(cleanup);
}
export async function cancelOperation(owner: string, id: string) {
  const key = keyFor(owner, id);
  // 短暂保留取消标记，拦截“取消先到、执行后到”及同一前端操作的后续请求。
  for (const [entry, expires] of cancelled)
    if (expires < Date.now()) cancelled.delete(entry);
  cancelled.set(key, Date.now() + 300_000);
  const operation = operations.get(key);
  if (!operation) return false;
  operation.controller.abort(new OperationCancelledError());
  await clean(operation);
  return true;
}

/** 长连接需要在返回 Response 后仍保留注册，直到流结束。 */
export function registerStreamOperation(owner: string, id: string, external?: AbortSignal) {
  const key = keyFor(owner, id);
  if (operations.has(key)) throw new Error("同一操作正在执行，请勿重复提交");
  let resolveCleanup!: (cleanup: (() => Promise<unknown>) | undefined) => void;
  const cleanupReady = new Promise<(() => Promise<unknown>) | undefined>((resolve) => { resolveCleanup = resolve; });
  const operation: Operation = { controller: new AbortController(), cleanups: [async () => { await (await cleanupReady)?.(); }] };
  operations.set(key, operation);
  const abort = (timedOut = false) => operation.controller.abort(new OperationCancelledError(timedOut));
  const abortExternal = () => abort();
  external?.addEventListener("abort", abortExternal, { once: true });
  if (external?.aborted || (cancelled.get(key) || 0) > Date.now()) abort();
  return {
    signal: operation.controller.signal,
    abort,
    run<T>(action: () => T) { return context.run(operation, action); },
    onCancel(cleanup: () => Promise<unknown>) {
      resolveCleanup(cleanup);
      const handleAbort = () => { void clean(operation).catch((error) => console.error("流取消清理失败", error)); };
      operation.controller.signal.addEventListener("abort", handleAbort, { once: true });
      if (operation.controller.signal.aborted) handleAbort();
    },
    waitForCleanup() { return operation.cleaning || Promise.resolve(); },
    finish() {
      resolveCleanup(undefined);
      external?.removeEventListener("abort", abortExternal);
      if (operations.get(key) === operation) operations.delete(key);
    },
  };
}
export async function runCancellableOperation<T>(
  owner: string,
  id: string,
  action: () => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number | null; idleTimeoutMs?: number } = {},
): Promise<T> {
  if (options.timeoutMs !== undefined && options.timeoutMs !== null &&
    (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1))
    throw new Error("操作总时限必须为正整数毫秒数");
  if (options.idleTimeoutMs !== undefined && (!Number.isSafeInteger(options.idleTimeoutMs) || options.idleTimeoutMs < 1))
    throw new Error("阶段停滞时限必须为正整数毫秒数");
  const key = keyFor(owner, id);
  if ((cancelled.get(key) || 0) > Date.now())
    throw new OperationCancelledError();
  if (operations.has(key)) throw new Error("同一操作正在执行，请勿重复提交");
  const operation: Operation = {
    controller: new AbortController(),
    cleanups: [],
  };
  operations.set(key, operation);
  const abort = () => operation.controller.abort(new OperationCancelledError());
  const external = options.signal;
  external?.addEventListener("abort", abort, { once: true });
  if (external?.aborted) abort();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  if (options.idleTimeoutMs !== undefined) {
    operation.progress = () => {
      if (operation.controller.signal.aborted) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => operation.controller.abort(new OperationCancelledError(true, "idle")), options.idleTimeoutMs);
    };
    operation.progress();
  }
  const timer = options.timeoutMs === null ? undefined : setTimeout(
    () => operation.controller.abort(new OperationCancelledError(true)),
    options.timeoutMs ?? 180_000,
  );
  let rejectAbort!: (error: unknown) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const reject = () => rejectAbort(operation.controller.signal.reason);
  operation.controller.signal.addEventListener("abort", reject, { once: true });
  if (operation.controller.signal.aborted) reject();
  try {
    return await context.run(operation, () =>
      Promise.race([
        Promise.resolve().then(async () => {
          assertOperationActive();
          const result = await action();
          assertOperationActive();
          return result;
        }),
        aborted,
      ]),
    );
  } finally {
    operation.progress = undefined;
    clearTimeout(idleTimer);
    clearTimeout(timer);
    external?.removeEventListener("abort", abort);
    operation.controller.signal.removeEventListener("abort", reject);
    try {
      if (operation.controller.signal.aborted) await clean(operation);
    } finally {
      for (const [entry, value] of operations)
        if (value === operation) operations.delete(entry);
    }
  }
}

export async function cancellableRequest(
  request: Request,
  owner: string,
  action: () => Promise<Response>,
  options: { timeoutMs?: number } = {},
) {
  const id = request.headers.get("x-operation-id") || crypto.randomUUID();
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
    return Response.json({ error: "操作编号不正确" }, { status: 400 });
  try {
    return await runCancellableOperation(owner, id, action, {
      signal: request.signal,
      timeoutMs: options.timeoutMs,
    });
  } catch (error) {
    if (error instanceof OperationCancelledError)
      return Response.json(
        { error: error.message, cancelled: true },
        { status: error.timedOut ? 504 : 499 },
      );
    throw error;
  }
}
