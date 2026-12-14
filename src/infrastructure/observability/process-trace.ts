import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

type TraceOptions = {
  enabled?: boolean;
  directory?: string;
  console?: boolean;
};
type Fields = Record<string, string | number | boolean | undefined>;
type TraceContext = {
  id: string;
  failures: number;
  sequence: number;
  pending: Promise<void>;
  emit: (event: string, fields?: Fields) => void;
};
// 开发环境热更新与不同服务端入口共用上下文，保证一个请求的阶段编号不丢失。
const traceGlobal = globalThis as typeof globalThis & {
  __patentProcessTraceStorage?: AsyncLocalStorage<TraceContext>;
};
const storage = (traceGlobal.__patentProcessTraceStorage ||=
  new AsyncLocalStorage<TraceContext>());

/** 只记录分类和状态，不记录异常原文、堆栈、模型输入输出或凭证。 */
function errorFields(error: unknown): Fields {
  const value = error as {
    name?: string;
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
    detail?: string;
    responseCharacters?: number;
    deadlineScope?: string;
    timedOut?: boolean;
    timeoutKind?: string;
    findingIndex?: number;
    field?: string;
  };
  const text = `${value?.name} ${value?.message} ${value?.code}`;
  const status = Number(value?.status || value?.statusCode) || undefined;
  const reason = value?.timedOut || status === 408 || status === 504 || /timeout|timed out|abort/i.test(text)
    ? "timeout"
    : status === 401 || status === 403
      ? "authentication"
      : status === 429
        ? "rate_limit"
        : status === 400 || status === 422
          ? "request_parameters"
          : /connect|network|fetch|ENOTFOUND|ECONN/i.test(text)
            ? "connection"
            : /Zod|Syntax|schema|json|parse|structured|ProblemDetectionValidation|ProblemDetectionGrounding/i.test(text)
              ? "invalid_format"
              : /DisclosureKeywordsMissing/.test(text)
                ? "missing_keywords"
                : "execution_error";
  return {
    reason,
    timeoutKind: value?.timedOut && ["overall", "idle"].includes(value.timeoutKind || "") ? value.timeoutKind : undefined,
    deadlineScope: ["stage", "overall"].includes(value?.deadlineScope || "")
      ? value!.deadlineScope
      : undefined,
    errorType: /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value?.name || "")
      ? value!.name
      : "Error",
    httpStatus: status,
    outputDetail: [
      "empty_answer",
      "truncated_answer",
      "invalid_json",
      "invalid_schema",
      "unmatched_quote",
    ].includes(value?.detail || "")
      ? value!.detail
      : undefined,
    findingIndex: Number.isInteger(value?.findingIndex) && value!.findingIndex! >= 0 && value!.findingIndex! < 12 ? value!.findingIndex : undefined,
    outputField: ["issues", "quote", "problem", "suggestion"].includes(value?.field || "") ? value!.field : undefined,
    responseCharacters:
      typeof value?.responseCharacters === "number" &&
      Number.isFinite(value.responseCharacters)
        ? value.responseCharacters
        : undefined,
  };
}

export function recordProcessError(stage: string, error: unknown) {
  const trace = storage.getStore();
  if (!trace) return;
  trace.failures++;
  trace.emit("stage.error", { stage, ...errorFields(error) });
}

/** 只接受摘要及计数，比较独立请求时不把交底书正文、模型正文或凭证写入日志。 */
export function recordProcessSnapshot(stage: string, snapshot: {
  inputHash?: string; outputHash?: string; configHash?: string; policyVersion?: string; itemCount?: number;
  inputCharacters?: number; outputCharacters?: number; timeoutMs?: number;
}) {
  const trace = storage.getStore();
  if (!trace) return;
  const fields: Fields = { stage };
  for (const key of ["inputHash", "outputHash", "configHash"] as const)
    if (/^[a-f0-9]{64}$/.test(snapshot[key] || "")) fields[key] = snapshot[key];
  if (/^[A-Za-z0-9.-]{1,50}$/.test(snapshot.policyVersion || "")) fields.policyVersion = snapshot.policyVersion;
  if (Number.isSafeInteger(snapshot.itemCount) && snapshot.itemCount! >= 0) fields.itemCount = snapshot.itemCount;
  for (const key of ["inputCharacters", "outputCharacters", "timeoutMs"] as const)
    if (Number.isSafeInteger(snapshot[key]) && snapshot[key]! >= 0) fields[key] = snapshot[key];
  trace.emit("stage.snapshot", fields);
}

/** 没有请求追踪上下文时直接运行，独立测试和现有调用方保持原行为。 */
export async function traceStage<T>(
  stage: string,
  action: () => Promise<T>,
  metrics: Record<string, number> = {},
): Promise<T> {
  const trace = storage.getStore();
  if (!trace) return action();
  const stageId = ++trace.sequence;
  const start = performance.now();
  trace.emit("stage.start", {
    ...Object.fromEntries(
      Object.entries(metrics).filter(
        ([key, value]) =>
          /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) &&
          typeof value === "number" &&
          Number.isFinite(value),
      ),
    ),
    stage,
    stageId,
  });
  try {
    const result = await action();
    const object = result as {
      status?: string;
      issues?: unknown[];
      patches?: unknown[];
      materialExtractionIssue?: unknown;
    } | null;
    const failed = object?.status === "failed" || object?.status === "error";
    if (failed) trace.failures++;
    trace.emit("stage.end", {
      stage,
      stageId,
      status: failed ? "failed" : "passed",
      ms: Math.round(performance.now() - start),
      count: Array.isArray(result) ? result.length : undefined,
      characters: typeof result === "string" ? result.length : undefined,
      issueCount: Array.isArray(object?.issues)
        ? object.issues.length
        : undefined,
      patchCount: Array.isArray(object?.patches)
        ? object.patches.length
        : undefined,
    });
    return result;
  } catch (error) {
    trace.failures++;
    trace.emit("stage.end", {
      stage,
      stageId,
      status: "failed",
      ms: Math.round(performance.now() - start),
      ...errorFields(error),
    });
    throw error;
  }
}

/** 在真实网页请求内启用追踪，日志按事件立即追加，卡住时也能看到最后一个开始阶段。 */
export async function withProcessTrace(
  operation: string,
  action: () => Promise<Response>,
  options: TraceOptions = {},
): Promise<Response> {
  const enabled =
    options.enabled ??
    (process.env.PROCESS_TRACE_ENABLED?.toLowerCase() !== "false" &&
      (!process.env.NODE_TEST_CONTEXT ||
        process.env.PROCESS_TRACE_ENABLED === "true"));
  if (!enabled) return action();
  const id = randomUUID();
  const directory =
    options.directory ||
    process.env.PROCESS_TRACE_DIR ||
    path.join(process.cwd(), "logs", "process");
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const file = path.join(directory, `${day}.jsonl`);
  let writeWarning = false;
  const context: TraceContext = {
    id,
    failures: 0,
    sequence: 0,
    pending: Promise.resolve(),
    emit(event, fields = {}) {
      const entry = {
        time: new Date().toISOString(),
        traceId: id,
        operation,
        event,
        ...fields,
      };
      if (options.console !== false)
        console.info("[process]", JSON.stringify(entry));
      context.pending = context.pending
        .then(async () => {
          await mkdir(directory, { recursive: true });
          await appendFile(file, JSON.stringify(entry) + "\n", "utf8");
        })
        .catch(() => {
          if (!writeWarning)
            console.warn("[process] 运行日志写入失败，业务请求继续执行。");
          writeWarning = true;
        });
    },
  };
  return storage.run(context, async () => {
    const start = performance.now();
    context.emit("request.start");
    try {
      const response = await action();
      context.emit("request.end", {
        status: !response.ok
          ? "failed"
          : context.failures
            ? "degraded"
            : "passed",
        httpStatus: response.status,
        ms: Math.round(performance.now() - start),
      });
      const headers = new Headers(response.headers);
      headers.set("X-Process-Trace-Id", id);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      context.emit("request.end", {
        status: "failed",
        ms: Math.round(performance.now() - start),
        ...errorFields(error),
      });
      throw error;
    } finally {
      // 日志目录不可写或磁盘异常不能使业务请求一直等待。
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        context.pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1000);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
  });
}
