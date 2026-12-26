import { setTimeout as delay } from "node:timers/promises";

export function isTokenHubVL(model: string, base: string) {
  return model === "kinfra-vl-embedding-8b" &&
    /^https:\/\/tokenhub\.tencentmaas\.com\/v1\/*$/i.test(base);
}

export class TokenHubEmbeddingError extends Error {
  constructor(readonly status: number, readonly retryAfter = 0) {
    super(status === 200 ? "腾讯向量数据格式或维度错误" : `腾讯向量服务请求失败（${status}）`);
  }
}

// 多模态接口会把同一请求的所有片段融合成一条向量。不同文本必须分别调用。
export async function embedTokenHubTexts(
  texts: string[],
  config: { base: string; model: string; key: string },
  signal?: AbortSignal,
  offline = false,
) {
  const { base, model, key } = config;
  const stop = new AbortController();
  const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const result: number[][] = new Array(texts.length);
  let next = 0;
  async function one(text: string) {
    for (let attempt = 0; ; attempt++) {
      combined.throwIfAborted();
      try {
        const response = await fetch(base.replace(/\/+$/, "") + "/embeddings/multimodal", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, input: [{ type: "text", text }], encoding_format: "float" }),
          signal: AbortSignal.any([combined, AbortSignal.timeout(offline ? 120_000 : 8000)]),
          redirect: "error",
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new TokenHubEmbeddingError(response.status, Number(response.headers?.get("retry-after")));
        }
        const { data } = await response.json();
        const vector = data?.[0]?.embedding;
        if (!Array.isArray(data) || data.length !== 1 || data[0]?.index !== 0 ||
            !Array.isArray(vector) || vector.length !== 4096 || !vector.every(Number.isFinite) ||
            !vector.some(x => x !== 0)) throw new TokenHubEmbeddingError(200);
        return vector as number[];
      } catch (error) {
        if (!offline || attempt >= 4 || combined.aborted ||
            (error instanceof TokenHubEmbeddingError && error.status < 500 &&
             ![408, 429].includes(error.status))) throw error;
        const limited = error instanceof TokenHubEmbeddingError && error.status === 429;
        const seconds = limited ? Math.min(120, Math.max(1, error.retryAfter || 60)) : 2 ** attempt;
        await delay(seconds * 1000, undefined, { signal: combined });
      }
    }
  }
  async function worker() {
    while (next < texts.length) {
      const i = next++;
      result[i] = await one(texts[i]);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(8, texts.length) }, worker));
    return result;
  } finally {
    stop.abort();
  }
}
