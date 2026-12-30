import { withVisionCapacity } from "@/infrastructure/ai/model-concurrency";
import {
  disclosureActionTimeoutMs,
  figureTimeoutMs,
} from "@/infrastructure/ai/runtime-config";
import { modelErrorStatus } from "@/infrastructure/ai/structured-output";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { assertOperationActive, OperationCancelledError } from "@/infrastructure/operations/cancellation";
import {
  preparationCall,
  preparationSignal,
  withPreparationBudget,
} from "@/modules/patent-search/server/preparation-budget";
import {
  describeVisualError,
  isVisualTimeout,
  isVisualTruncation,
  withVisualRetry,
} from "../disclosure-parse/visual-retry";

/** 同批附图共享交底书操作预算，给已完成结果的校验和保存留出时间。 */
export function withImageDetectionBudget<T>(action: () => Promise<T>) {
  const total = disclosureActionTimeoutMs("check-images");
  return withPreparationBudget(action, total - Math.min(10_000, Math.floor(total / 10)));
}

/** 只向前端提供可操作的分类提示，不透传上游响应、图片数据或服务配置。 */
export class ImageDetectionError extends Error {
  readonly name = "ImageDetectionError";
  readonly status: number;

  constructor(error: unknown, queueExpired = false) {
    const status = modelErrorStatus(error);
    const description = describeVisualError(error);
    let message: string;
    let httpStatus = 502;
    if (queueExpired) {
      message = "图片检测排队超时，请稍后重试。";
      httpStatus = 504;
    } else if (isVisualTimeout(error, status)) {
      message = "图片模型响应超时，请稍后重试。若持续超时，请联系管理员检查视觉服务。";
      httpStatus = 504;
    } else if (status === 413 || status === 415) {
      message = status === 413
        ? "图片超出视觉服务的大小限制，请压缩图片后重新上传。"
        : "视觉服务不支持该图片格式，请转为 PNG 或 JPEG 后重新上传。";
    } else if (isVisualTruncation(error)) {
      message = description + "。";
    } else if (status === 429 || (status && status >= 500)) {
      message = status === 429 ? "图片模型服务限流，请稍后重试。" : "图片模型服务暂不可用，请稍后重试。";
      httpStatus = 503;
    } else if (status && [400, 401, 402, 403, 404, 422].includes(status)) {
      message = description + "，请联系管理员处理。";
    } else if (error instanceof Error && /OPENAI_VISION_|AI_VISION_/.test(error.message)) {
      message = "图片模型配置不完整或无效，请联系管理员检查视觉服务。";
    } else {
      message = description + "，请重试。";
    }
    super(message);
    this.status = httpStatus;
  }
}

/** 与文档视觉识别共用并发队列和重试规则。仅获得容量后才开始单次模型计时。 */
export function runImageDetection<T>(
  attempt: (signal: AbortSignal, timeout: number, retry: boolean, compact: boolean) => Promise<T>,
  options?: {
    canReduce?: boolean;
    stats?: { queueMs: number; attempts: number; retryReason?: string };
  },
) {
  return withImageDetectionBudget(async () => {
    const overall = preparationSignal();
    let waiting = true;
    try {
      return await withVisualRetry((retry, previous) => {
        const stats = options?.stats;
        const oversized = modelErrorStatus(previous) === 413;
        const compact = retry && (oversized || isVisualTimeout(previous));
        if (stats && retry) stats.retryReason = oversized ? "图片过大" : describeVisualError(previous);
        const queuedAt = Date.now();
        waiting = true;
        return withVisionCapacity(overall, () => {
          waiting = false;
          if (stats) {
            stats.queueMs += Date.now() - queuedAt;
            stats.attempts++;
          }
          const timeout = figureTimeoutMs(retry);
          return preparationCall(signal => attempt(signal, timeout, retry, compact), timeout);
        }).finally(() => {
          if (waiting && stats) stats.queueMs += Date.now() - queuedAt;
        });
      }, overall, options?.canReduce);
    } catch (error) {
      assertOperationActive();
      if (error instanceof OperationCancelledError) throw error;
      recordProcessError("disclosure.image_detection", error);
      throw new ImageDetectionError(error, waiting && overall.aborted);
    }
  });
}
