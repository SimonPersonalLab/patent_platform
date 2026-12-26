import type { PatentSearchConfig } from "./config";
import { embedTokenHubTexts, isTokenHubVL } from "@/infrastructure/ai/tokenhub-embedding";

import type { Json } from "../../contracts/opensearch";
export type { Json } from "../../contracts/opensearch";
export type SearchRequest = (
  path: string,
  body?: Json | string,
  method?: string,
) => Promise<Json>;

export class OpenSearchError extends Error {
  constructor(
    public status: number,
    public errorType: string,
  ) {
    super(`OpenSearch 请求失败（${status}，${errorType}）`);
  }
}

/** 仅标记 OpenSearch 的连接、网关不可用与超时，供工作台选择降级。 */
export class OpenSearchUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "OpenSearchUnavailableError";
  }
}

export class OpenSearchNotConfiguredError extends Error {
  constructor() {
    super("权利要求及说明书检索需配置 OpenSearch");
    this.name = "OpenSearchNotConfiguredError";
  }
}

export const isMissingIndex = (error: unknown) =>
  error instanceof OpenSearchError &&
  error.status === 404 &&
  error.errorType === "index_not_found_exception";

export function createSearchRequest(
  config: PatentSearchConfig,
  signal?: AbortSignal,
): SearchRequest {
  return async (path, body, method = body ? "POST" : "GET") => {
    const headers: Record<string, string> = {
      "Content-Type":
        typeof body === "string" ? "application/x-ndjson" : "application/json",
    };
    if (config.apiKey) headers.Authorization = `ApiKey ${config.apiKey}`;
    else if (config.username)
      headers.Authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
    const timeout = AbortSignal.timeout(config.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    let data: Json & { error?: { type?: string; root_cause?: Array<{ type?: string }> }; timed_out?: boolean; _shards?: { failed?: number } };
    try {
      response = await fetch(`${config.url}/${path}`, {
        method, headers,
        body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
        signal: requestSignal,
        cache: "no-store",
        redirect: "error",
      });
      data = await response.json().catch((error) => {
        if (requestSignal.aborted) throw error;
        return {};
      });
    } catch (error) {
      const timedOut = timeout.aborted || (signal?.aborted && signal.reason?.name === "TimeoutError");
      if (signal?.aborted && !timedOut) throw error;
      const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (timedOut || (error instanceof Error && error.name === "TimeoutError") ||
          (error instanceof TypeError && /fetch failed/i.test(error.message)) ||
          /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(code))
        throw new OpenSearchUnavailableError(timedOut ? "OpenSearch 请求超时 (Timeout)" : "OpenSearch 连接不可用", error);
      throw error;
    }
    if ([502, 503, 504].includes(response.status))
      throw new OpenSearchUnavailableError(`OpenSearch 服务暂不可用（${response.status}）`);
    if (!response.ok)
      throw new OpenSearchError(
        response.status,
        data.error?.type ||
          data.error?.root_cause?.[0]?.type ||
          "request_error",
      );
    if (data.timed_out)
      throw new OpenSearchUnavailableError("OpenSearch 检索超时 (Timeout)");
    if ((data._shards?.failed ?? 0) > 0)
      throw new Error("OpenSearch 检索超时或存在失败分片，未返回完整结果");
    return data;
  };
}

/** 延迟调用：向量数据缺失时不会访问 Embedding 服务。 */
export async function embedPatentQuery(
  text: string,
  config: PatentSearchConfig,
  signal: AbortSignal,
): Promise<number[]> {
  if (!config.embeddingModel || !config.embeddingKey)
    throw new Error("专利查询 Embedding 配置不完整");
  const { embeddingModel: model, embeddingUrl: base, embeddingKey: key } = config;
  if (isTokenHubVL(model, base))
    return (await embedTokenHubTexts([text], { model, base, key }, signal))[0];
  const response = await fetch(
    `${config.embeddingUrl.replace(/\/$/, "")}/embeddings`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.embeddingKey}`,
      },
      body: JSON.stringify({ model: config.embeddingModel, input: text }),
      signal,
      redirect: "error",
    },
  );
  if (!response.ok)
    throw new Error(`专利查询向量生成失败（${response.status}）`);
  const vector = (await response.json()).data?.[0]?.embedding;
  if (
    !Array.isArray(vector) ||
    !vector.length ||
    !vector.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    )
  )
    throw new Error("Embedding 服务未返回有效向量");
  return vector;
}
