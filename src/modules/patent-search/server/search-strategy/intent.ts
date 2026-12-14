import { searchStrategyFieldsSchema } from "../../contracts/agent";
import {
  enforceSearchExclusions,
} from "../../domain/exclusion-policy";

export function normalizeSearchStrategyIntent(
  raw: unknown,
  request: string,
): unknown {
  const parsed = searchStrategyFieldsSchema.safeParse(raw);
  if (!parsed.success) return raw;
  const normalized = enforceSearchExclusions(parsed.data, request);
  return normalized === parsed.data ? raw : normalized;
}

/** 兼容旧的待确认记录：只依据保存的用户原文，不能拿模型生成的 topic 猜测意图。 */
export function restorePendingSearchIntent(
  pending: unknown,
  preview: string | null,
): unknown {
  if (!pending || typeof pending !== "object" || Array.isArray(pending))
    return pending;
  const record = pending as Record<string, unknown>;
  const request =
    typeof record.originalRequest === "string"
      ? record.originalRequest
      : preview && preview.length < 160
        ? preview
        : "";
  const strategy = normalizeSearchStrategyIntent(record.strategy, request);
  return strategy === record.strategy ? pending : { ...record, strategy };
}
