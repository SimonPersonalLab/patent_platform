import { setTimeout as delay } from "node:timers/promises";
import { slowModelProfile } from "@/infrastructure/ai/runtime-config";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { modelErrorStatus } from "@/infrastructure/ai/structured-output";
import { recordProcessError } from "@/infrastructure/observability/process-trace";

function signature(error: unknown) {
  const value = error as {
    name?: string;
    message?: string;
    code?: string;
    detail?: string;
  };
  return `${value?.name || ""} ${value?.message || ""} ${value?.code || ""} ${value?.detail || ""}`;
}
export function isVisualTruncation(error: unknown) {
  return /truncated_answer|length limit|finish_reason.{0,5}length|output.{0,10}(?:limit|length)/i.test(
    signature(error),
  );
}
export function isVisualTimeout(error: unknown, status = modelErrorStatus(error)) {
  return status === 408 || status === 504 ||
    ((!status || status >= 500) && /timeout|timed.?out|ETIMEDOUT|deadline/i.test(signature(error)));
}
export function describeVisualError(error: unknown) {
  const status = modelErrorStatus(error),
    text = signature(error);
  if (isVisualTruncation(error))
    return "模型输出达到长度上限，需缩小识别范围后重试";
  if (status === 401 || status === 403)
    return "图片模型认证或权限校验失败，请检查服务端配置";
  if (status === 402) return "图片模型账户余额不足";
  if (status === 400 || status === 404 || status === 422)
    return "图片模型或请求参数配置错误";
  if (status === 429) return "图片模型服务限流";
  if (isVisualTimeout(error, status)) return "图片模型响应超时";
  if (
    /JSON|schema|structured|invalid_format|invalid_json|invalid_schema|empty_answer|Zod/i.test(
      text,
    )
  )
    return "图片模型返回格式不符合约定";
  if (/connect|network|fetch|ECONN|ENOTFOUND/i.test(text))
    return "图片模型连接失败";
  return "图片识别未返回有效结果，请查看服务日志";
}

/** 每项最多补做一次，整体超时/取消和永久配置错误不重试。 */
export async function withVisualRetry<T>(
  attempt: (retry: boolean, previous?: unknown) => Promise<T>,
  overall?: AbortSignal,
  canReduceImage = false,
) {
  try {
    return await attempt(false);
  } catch (error) {
    assertOperationActive();
    const status = modelErrorStatus(error);
    if (overall?.aborted || (error as { deadlineScope?: string })?.deadlineScope === "overall")
      throw error;
    if (slowModelProfile() && isVisualTimeout(error, status)) throw error;
    const transient =
      (canReduceImage && status === 413) ||
      status === 408 ||
      status === 429 ||
      (status !== undefined && status >= 500) ||
      (!status &&
        /timeout|timed.?out|ETIMEDOUT|connect|network|fetch|ECONN|ENOTFOUND|JSON|schema|structured|invalid_json|invalid_schema|empty_answer|Zod/i.test(
          signature(error),
        ));
    // 原请求已经被截断时不原样重发；由调用方缩小视觉任务，或明确保留未完成状态。
    if (!transient || isVisualTruncation(error)) throw error;
    recordProcessError("disclosure.visual_retry", error);
    if (status === 429) {
      const headers = (error as { headers?: Headers & Record<string, string> }).headers;
      const raw = headers?.get?.("retry-after") ?? headers?.["retry-after"];
      const wait = raw ? (Number.isFinite(+raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()) : 1000;
      // 不能在服务指定的冷却期内提前重发，长时间限流交由用户稍后恢复。
      if (wait > 30000) throw error;
      await delay(Math.max(250, wait || 1000), undefined, { signal: overall });
      assertOperationActive();
    }
    return attempt(true, error);
  }
}
