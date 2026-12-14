import type { PatentSearchResponse } from "../contracts/search";
import type { SearchStrategy } from "../contracts/agent";

export interface PatentSearchSnapshot {
  searchedAt?: string;
  result: Pick<PatentSearchResponse, "items"> &
    Partial<Omit<PatentSearchResponse, "items">> & {
      strategy?: Partial<SearchStrategy>;
    };
}

function isResult(
  value: unknown,
): value is PatentSearchSnapshot["result"] & {
  history?: unknown;
  searchedAt?: unknown;
} {
  return Boolean(
    value &&
    typeof value === "object" &&
    Array.isArray((value as { items?: unknown }).items),
  );
}

/** 当前结果读取：兼容旧记录，但不恢复或累积多轮快照。 */
export function readLatestPatentSearchResult(
  value: unknown,
): PatentSearchSnapshot | null {
  if (!value || typeof value !== "object") return null;
  if (isResult(value)) {
    const { history: _history, searchedAt, ...result } = value;
    return {
      searchedAt: typeof searchedAt === "string" ? searchedAt : undefined,
      result,
    };
  }
  const history = (value as { history?: unknown }).history;
  if (Array.isArray(history)) {
    for (let index = history.length - 1; index >= 0; index--) {
      const entry = history[index];
      if (entry && typeof entry === "object" && isResult(entry.result)) {
        const latest = readLatestPatentSearchResult(entry.result)!;
        return {
          ...latest,
          searchedAt:
            typeof entry.searchedAt === "string"
              ? entry.searchedAt
              : latest.searchedAt,
        };
      }
    }
  }
  return null;
}
