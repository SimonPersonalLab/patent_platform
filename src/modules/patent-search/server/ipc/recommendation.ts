import type { Exclusion } from "../search/recommendation-corpus";
import { operationSignal } from "@/infrastructure/operations/cancellation";
import { embedTokenHubTexts, isTokenHubVL, TokenHubEmbeddingError } from "@/infrastructure/ai/tokenhub-embedding";
import { ipcVectorStore, readIpcCatalog } from "./ipc-redis";
import { createHash, randomUUID } from "node:crypto";
import { endianness } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { IpcDiagnosticError, ipcFailureCode, type IpcDiagnosticCode } from "./diagnostics";

import { prepareIpcRanking, rankIpc, terms, specific, type IpcEvidence, type IpcReplay } from "@/modules/patent-search/server/ipc/rank";

export async function embed(texts: string[], signal?: AbortSignal) {
  const env = process.env;
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  if (!model || !base || /^your-/i.test(model)) return undefined;
  const embeddingKey = env.PATENT_EMBEDDING_API_KEY || env.OPENAI_EMBEDDING_API_KEY;
  const maxAttempts = process.env.IPC_OFFLINE_VECTOR_BUILD === "1" ? 5 : 1;
  if (isTokenHubVL(model, base)) {
    if (!embeddingKey) throw new IpcDiagnosticError("IPC_VECTOR_AUTH");
    try {
      return await embedTokenHubTexts(texts, { model, base, key: embeddingKey }, signal, maxAttempts > 1);
    } catch (error) {
      if (!(error instanceof TokenHubEmbeddingError)) throw error;
      if (error.status === 200) throw new IpcDiagnosticError("IPC_VECTOR_FORMAT");
      throw Object.assign(new IpcDiagnosticError([401, 403].includes(error.status) ? "IPC_VECTOR_AUTH" : "IPC_VECTOR_HTTP"),
        { httpStatus: error.status, retryAfter: error.retryAfter });
    }
  }
  const key = embeddingKey || env.OPENAI_API_KEY || "not-required";
  const url = base.replace(/\/+$/, "") + "/embeddings";
  let response: Response | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeout = AbortSignal.timeout(maxAttempts > 1 ? 120_000 : 8000);
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: texts }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
      });
    } catch (error) {
      if (attempt === maxAttempts || signal?.aborted) throw error;
      await delay(1000 * 2 ** (attempt - 1), undefined, { signal });
      continue;
    }
    if (attempt === maxAttempts || (response.status !== 429 && response.status < 500)) break;
    await response.body?.cancel();
    await delay(1000 * 2 ** (attempt - 1), undefined, { signal });
  }
  if (!response) throw new IpcDiagnosticError("IPC_VECTOR_CONNECTION");
  if (!response.ok) {
    const error = new IpcDiagnosticError([401, 403].includes(response.status) ? "IPC_VECTOR_AUTH" : "IPC_VECTOR_HTTP");
    throw Object.assign(error, { httpStatus: response.status });
  }
  let data: unknown;
  try { data = (await response.json()).data; } catch { throw new IpcDiagnosticError("IPC_VECTOR_FORMAT"); }
  if (!Array.isArray(data) || data.length !== texts.length) throw new IpcDiagnosticError("IPC_VECTOR_FORMAT");
  const vectors = Array.from({ length: texts.length }, (_, index) => data.find(item => item?.index === index)?.embedding);
  if (vectors.some(value => !unitVector(value)) || vectors.some(value => value.length !== vectors[0].length)) throw new IpcDiagnosticError("IPC_VECTOR_FORMAT");
  return vectors;
}

// 只缓存在线查询，不参与字典构建。缓存键按模型、版本、凭据隔离，不保存明文。
const queries = new Map<string, { expires: number; vector: number[] }>();
let active = 0, cooldown = 0, reducedUntil = 0;
const waiting = new Set<() => void>();
async function reserveRequest(signal?: AbortSignal) {
  while (!signal?.aborted && Date.now() >= cooldown) {
    if (active < (Date.now() < reducedUntil ? 3 : 8)) {
      active++;
      return true;
    }
    await new Promise<void>(resolve => {
      const resume = () => {
        waiting.delete(resume);
        signal?.removeEventListener("abort", resume);
        resolve();
      };
      waiting.add(resume);
      signal?.addEventListener("abort", resume, { once: true });
    });
  }
  return false;
}

export async function recommendationVectors(texts: string[], signal?: AbortSignal, onFailure?: (error: unknown) => void) {
  signal?.throwIfAborted();
  const result = new Map<string, number[]>();
  const env = process.env, model = embeddingKey();
  if (!model) return result;
  const single = isTokenHubVL(env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL || "",
    env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL || "");
  const identity = JSON.stringify([model, env.PATENT_EMBEDDING_API_KEY || env.OPENAI_EMBEDDING_API_KEY || env.OPENAI_API_KEY]);
  const pending = [...new Set(texts)].flatMap(text => {
    const key = createHash("sha256").update(identity).update(text).digest("hex");
    const cached = single ? queries.get(key) : undefined;
    if (!cached || cached.expires <= Date.now()) return [{ text, key }];
    result.set(text, cached.vector);
    return [];
  });
  let next = 0, failure: unknown;
  async function worker() {
    const size = single ? 1 : 10;
    while (next < pending.length && !signal?.aborted) {
      if (single && !await reserveRequest(signal)) {
        failure ||= new IpcDiagnosticError("IPC_VECTOR_HTTP");
        return;
      }
      try {
        if (next >= pending.length || signal?.aborted) return;
        const batch = pending.slice(next, next + size);
        next += size;
        const values = await embed(batch.map(x => x.text), signal);
        values?.forEach((vector, i) => {
          const { text, key } = batch[i];
          result.set(text, vector);
          if (!single) return;
          if (queries.size >= 256) queries.delete(queries.keys().next().value!);
          queries.set(key, { vector, expires: Date.now() + 120_000 });
        });
      } catch (error) {
        failure ||= error;
        const http = error as { httpStatus?: number; retryAfter?: number };
        if (single && http.httpStatus === 429) {
          cooldown = Math.max(cooldown, Date.now() + Math.min(120, Math.max(1, http.retryAfter || 5)) * 1000);
          reducedUntil = cooldown + 60_000;
        }
        if (http.httpStatus === 401 || http.httpStatus === 403) return;
      } finally {
        if (single) {
          active--;
          if (Date.now() < cooldown) waiting.forEach(resume => resume());
          else waiting.values().next().value?.();
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(pending.length, single ? 8 : 1) }, worker));
  if (failure) onFailure?.(failure);
  return result;
}

export function unitVector(value: unknown) {
  if (!Array.isArray(value) || !value.length || !value.every(Number.isFinite)) return undefined;
  const norm = Math.sqrt(value.reduce((sum, n) => sum + n * n, 0));
  return norm > 0 && Number.isFinite(norm) ? Float32Array.from(value, n => n / norm) : undefined;
}

// 可选的紧凑存储保留排序实际使用的每一个 Float32 位，旧版 JSON 数组仍可读取。
const compactPrefix = "f32le-v1:";
export function encodeIpcVector(vector: Float32Array) {
  if (process.env.IPC_REDIS_VECTOR_FORMAT !== "f32le") return JSON.stringify(Array.from(vector));
  const bytes = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
  const payload = endianness() === "LE" ? bytes : Buffer.from(bytes).swap32();
  return compactPrefix + payload.toString("base64");
}

export function decodeIpcVector(value: string | null) {
  if (!value) return;
  let vector: Float32Array | undefined;
  if (value.startsWith(compactPrefix)) {
    const encoded = value.slice(compactPrefix.length);
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.length % 4 || bytes.toString("base64") !== encoded) return;
    if (endianness() !== "LE") bytes.swap32();
    vector = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    let norm = 0;
    for (const v of vector) norm += v * v;
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.0001) return;
  } else {
    try { vector = unitVector(JSON.parse(value)); } catch { return; }
  }
  const env = process.env;
  if (vector?.length !== 4096 && isTokenHubVL(
    env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL || "",
    env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL || "",
  )) return;
  return vector;
}

type Catalog = Awaited<ReturnType<typeof readIpcCatalog>>;
type VectorEntry = { text: string; vector: Float32Array };
type VectorIndex = {
  key: string; catalog: Catalog; vectors: Map<string, VectorEntry>;
  building: Promise<void>; retryAt: number; failure?: IpcDiagnosticCode;
};
type Runtime = { index?: VectorIndex; warming?: Promise<void>; warmError?: IpcDiagnosticCode };
const shared = globalThis as typeof globalThis & { patentIpcRuntime?: Runtime };
const runtime = shared.patentIpcRuntime ??= {};
const redisBatchSize = 100;
const batchSize = 20;

function vectorField(entry: Catalog[number], modelKey: string) {
  return createHash("sha256").update(JSON.stringify([modelKey, entry.code, entry.text])).digest("hex");
}

type BuildOptions = { concurrency?: number; onProgress?: (ready: number, total: number) => void };

async function loadVectors(catalog: Catalog, modelKey: string, vectors: Map<string, VectorEntry>, stagingKey?: string, options: BuildOptions = {}) {
  const store = ipcVectorStore();
  if (stagingKey && !store) throw new Error("请配置 IPC_REDIS_VECTOR_KEY");
  // 在线配置了向量库时只读 Redis，避免一次冷启动触发数万次付费向量计算。
  const cacheOnly = !!store && !stagingKey;
  const readSize = cacheOnly ? redisBatchSize : batchSize;
  const pending = catalog.filter(entry => !vectors.has(entry.code));
  async function loadBatch(offset: number) {
    const batch = pending.slice(offset, offset + readSize);
    const fields = batch.map(entry => vectorField(entry, modelKey));
    const staged: string[] = [];
    if (store) {
      const values = await store.redis.hmget(store.key, ...fields);
      for (const [i, entry] of batch.entries()) {
        const vector = decodeIpcVector(values[i]);
        if (!vector) continue;
        vectors.set(entry.code, { text: entry.text, vector });
        if (stagingKey) staged.push(fields[i], process.env.IPC_REDIS_VECTOR_FORMAT === "f32le"
          ? encodeIpcVector(vector) : values[i]!);
      }
    }
    if (cacheOnly) return;
    const missing = batch.filter(entry => !vectors.has(entry.code));
    if (missing.length) {
      let result: Awaited<ReturnType<typeof embed>>;
      try {
        result = await embed(missing.map(entry => entry.text));
      } catch (error) {
        throw new IpcDiagnosticError(ipcFailureCode(error, "vector"));
      }
      if (!result) throw new Error("请配置 Embedding 模型及地址");
      for (const [i, entry] of missing.entries()) {
        const vector = unitVector(result[i]);
        if (!vector) throw new Error("IPC 字典向量格式无效");
        if (stagingKey) staged.push(vectorField(entry, modelKey), process.env.IPC_REDIS_VECTOR_FORMAT === "f32le"
          ? encodeIpcVector(vector) : JSON.stringify(result[i]));
        vectors.set(entry.code, { text: entry.text, vector });
      }
    }
    if (store && stagingKey) {
      // Windows 便携包中的旧版 Redis 只接受单字段 HSET，批量写入使用 HMSET。
      const replies = await store.redis.multi().hmset(stagingKey, ...staged).expire(stagingKey, 3600).exec();
      if (!replies) throw new Error("IPC 临时向量写入失败");
      for (const [error] of replies) if (error) throw error;
    }
    options.onProgress?.(vectors.size, catalog.length);
    if (missing.length && offset + batchSize < pending.length) await delay(100);
  }
  let nextOffset = 0;
  let failed = false;
  const workers = Math.min(16, Math.max(1, Math.floor(options.concurrency || (cacheOnly ? 3 : 1))));
  const results = await Promise.allSettled(Array.from({ length: workers }, async () => {
    try {
      while (!failed && nextOffset < pending.length) {
        const offset = nextOffset;
        nextOffset += readSize;
        await loadBatch(offset);
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }));
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}

function embeddingKey(env: NodeJS.ProcessEnv = process.env) {
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  if (!model || !base || /^your-/i.test(model)) return undefined;
  return JSON.stringify([base.replace(/\/+$/, ""), model, env.PATENT_EMBEDDING_VERSION]);
}

// 本机评测缓存与 Redis 使用同一套模型、版本和字典文本标识。
export function ipcVectorFields(entries: Catalog, env: NodeJS.ProcessEnv) {
  const key = embeddingKey(env);
  if (!key) return [];
  return entries.map(entry => vectorField(entry, key));
}

export async function checkIpcVectors() {
  const key = embeddingKey();
  if (!key) throw new Error("请配置 Embedding 模型及地址");
  const store = ipcVectorStore();
  if (!store) throw new Error("请配置 IPC_REDIS_VECTOR_KEY");
  const catalog = await readIpcCatalog();
  let ready = 0;
  for (let offset = 0; offset < catalog.length; offset += redisBatchSize) {
    const fields = catalog.slice(offset, offset + redisBatchSize).map(entry => vectorField(entry, key));
    for (const value of await store.redis.hmget(store.key, ...fields)) {
      if (decodeIpcVector(value)) ready++;
    }
  }
  return { ready, total: catalog.length };
}

export async function prebuildIpcVectors(options: BuildOptions = {}) {
  const key = embeddingKey();
  if (!key) throw new Error("请配置 Embedding 模型及地址");
  const store = ipcVectorStore();
  if (!store) throw new Error("请配置 IPC_REDIS_VECTOR_KEY");
  const stagingKey = store.key + ":build:" + randomUUID();
  const vectors = new Map<string, VectorEntry>();
  try {
    await loadVectors(await readIpcCatalog(), key, vectors, stagingKey, options);
    await store.redis.eval(
      "if redis.call('HLEN', KEYS[1]) ~= tonumber(ARGV[1]) then return redis.error_reply('IPC staged vector count mismatch') end "
      + "redis.call('RENAME', KEYS[1], KEYS[2]); redis.call('PERSIST', KEYS[2]); return 1",
      2, stagingKey, store.key, vectors.size,
    );
    return vectors.size;
  } catch (error) {
    await store.redis.del(stagingKey).catch(() => undefined);
    throw error;
  }
}

function startIndex(catalog: Catalog) {
  const modelKey = embeddingKey();
  if (!modelKey) return undefined;
  const key = JSON.stringify([modelKey, process.env.REDIS_URL, process.env.IPC_REDIS_VECTOR_KEY, process.env.IPC_DICTIONARY_VERSION]);
  const { index } = runtime;
  if (index?.key === key && index.catalog === catalog && Date.now() < index.retryAt) return index;
  const vectors = new Map<string, VectorEntry>();
  if (index?.key === key) for (const entry of catalog) {
    const cached = index.vectors.get(entry.code);
    if (cached?.text === entry.text) vectors.set(entry.code, cached);
  }
  const next: VectorIndex = { key, catalog, vectors, building: Promise.resolve(), retryAt: Infinity };
  runtime.index = next;
  next.building = loadVectors(catalog, modelKey, vectors).then(() => {
    if (vectors.size < catalog.length) throw new IpcDiagnosticError("IPC_VECTOR_INCOMPLETE");
  }).catch(error => {
    next.failure = ipcFailureCode(error, process.env.IPC_REDIS_VECTOR_KEY ? "redis" : "vector");
    next.retryAt = Date.now() + 60_000;
  });
  return next;
}

export function ipcLoadStatus() {
  const index = runtime.index;
  const total = index?.catalog.length ?? 0;
  const ready = index?.vectors.size ?? 0;
  const failure = index?.failure || runtime.warmError;
  const state = failure ? "failed" : total && ready === total ? "ready"
    : runtime.warming || index ? "loading" : "idle";
  return { state, ready, total, failure };
}

export function warmIpcIndex() {
  if (runtime.warming) return runtime.warming;
  if (!process.env.REDIS_URL || !process.env.IPC_REDIS_VECTOR_KEY?.trim() || !embeddingKey()) return;
  runtime.warmError = undefined;
  runtime.warming = readIpcCatalog().then(async catalog => {
    await Promise.all([startIndex(catalog)?.building, prepareIpcRanking(catalog)]);
  })
    .catch(error => { runtime.warmError = ipcFailureCode(error, "redis"); })
    .finally(() => { runtime.warming = undefined; });
  return runtime.warming;
}

type RecommendOptions = {
  evaluation?: { requireSemantic?: boolean; exclude?: Exclusion; capture: (replay: IpcReplay) => void };
  signal?: AbortSignal;
  /** 明确提供时，以这些词作为本次主题，topic 中的其他文字仅供消歧。 */
  keywords?: readonly string[];
  onEvidence?: (items: IpcEvidence[]) => void;
  objectMethod?: string;
  /** 仅承诺字典和模型推荐的工具可以关闭专利库统计。 */
  useCorpus?: boolean;
  onDiagnostic?: (code: IpcDiagnosticCode) => void;
};
type RecommendationQuery = { focus: string; feature: string; tokens: Set<string>; background?: Set<string> };

async function recommendDictionaryIpc(
  { focus, feature, tokens, background }: RecommendationQuery,
  maxCount: number,
  options: RecommendOptions,
  onCatalog: (catalog: Catalog) => void,
) {
  const caller = operationSignal();
  const signal = options.signal && caller ? AbortSignal.any([options.signal, caller]) : options.signal || caller;
  signal?.throwIfAborted();
  const catalog = await readIpcCatalog();
  onCatalog(catalog);
  runtime.warmError = undefined;
  signal?.throwIfAborted();
  const corpus = startIndex(catalog);
  if (!corpus) options.onDiagnostic?.("IPC_VECTOR_NOT_CONFIGURED");
  const words = options.keywords?.length ? [...options.keywords] : [focus];
  const combination = options.objectMethod?.trim() || (words.length > 1 ? words.slice(0, 2).join(" ") : "");
  const inputs = [...new Set([focus, feature, combination].filter(Boolean))];
  const embeddings = corpus ? recommendationVectors(inputs, signal, error => options.onDiagnostic?.(ipcFailureCode(error, "vector")))
    : Promise.resolve(new Map<string, number[]>());
  const neighbors = options.useCorpus !== false && process.env.OPENSEARCH_URL
    ? import("@/modules/patent-search/server/search/recommendation-corpus")
      .then(({ similarPatents }) => similarPatents(words, feature, signal, options.evaluation?.exclude, !!options.evaluation,
        embeddings.then(values => values.get(feature)), options.evaluation?.requireSemantic))
      .catch(() => undefined)
    : undefined;
  const vectors = new Map<string, Float32Array>();
  for (const [text, value] of await embeddings) {
    const vector = unitVector(value);
    if (vector) vectors.set(text, vector);
  }
  signal?.throwIfAborted();
  if (corpus?.failure) options.onDiagnostic?.(corpus.failure);
  else if (corpus && corpus.vectors.size < catalog.length) options.onDiagnostic?.("IPC_VECTOR_BUILDING");
  const nearby = await neighbors;
  signal?.throwIfAborted();
  if (options.evaluation && !nearby) throw new Error("相似专利统计不可用");
  const ranked = rankIpc(catalog, {
    capture: options.evaluation?.capture,
    tokens, background, words, contextText: background ? feature : undefined, core: vectors.get(focus) || vectors.get(feature), feature: vectors.get(feature) || vectors.get(focus),
    combination: vectors.get(combination), vectors: corpus?.vectors, nearby,
  });
  if (ranked.incompatible) options.onDiagnostic?.("IPC_VECTOR_FORMAT");
  const candidates = ranked.items.slice(0, maxCount);
  if (!candidates.length) options.onDiagnostic?.("IPC_NO_MATCH");
  options.onEvidence?.(candidates.map(item => item.evidence));
  return candidates.map(({ entry: { code, description } }) => ({ code, description }));
}

export async function recommendIPC(topic: string, maxCount = 5, options: RecommendOptions = {}) {
  const caller = operationSignal();
  const signal = caller && options.signal ? AbortSignal.any([caller, options.signal]) : caller || options.signal;
  signal?.throwIfAborted();
  const query = topic.normalize("NFKC").trim().slice(0, 2000);
  // 编号和特征标签不是技术主题，不能仅凭发明名称或领域替缺失的关键词选类。
  const focus = (options.keywords ? options.keywords.join("、").normalize("NFKC").slice(0, 2000) : query)
    .replace(/\b[a-hy]\s*\d{2}\s*[a-z](?:\s*\d{1,4}(?:\s*\/\s*\d{2,6})?)?\b/gi, " ").trim();
  const tokens = terms(focus);
  if (![...tokens].some(specific) || maxCount <= 0) { options.onDiagnostic?.("IPC_NO_QUERY_TERMS"); return []; }
  const background = options.keywords && focus !== query ? terms(query) : undefined;
  const count = Math.min(10, Math.floor(maxCount));
  let catalog: Catalog | undefined;
  try {
    const items = await recommendDictionaryIpc({ focus, feature: query || focus, tokens, background }, count, { ...options, signal }, value => { catalog = value; });
    if (items.length || options.evaluation) return items;
  } catch (error) {
    if (options.evaluation) throw error;
    signal?.throwIfAborted();
    options.onDiagnostic?.(ipcFailureCode(error, "redis"));
  }
  try {
    const { recommendModelIpc } = await import("./model-recommendation");
    const items = await recommendModelIpc(focus, count, signal);
    signal?.throwIfAborted();
    // 字典可用时只接收真实存在的编号，中文释义仍来自字典。
    const known = catalog ? new Map(catalog.map(item => [item.code, item])) : undefined;
    const resolved = items.flatMap(item => {
      if (!known) return [{ code: item.code, description: item.description ? `模型推荐理由（未经字典核实）：${item.description}` : "模型推荐，未经字典核实" }];
      const entry = known.get(item.code);
      return entry ? [{ code: entry.code, description: entry.description }] : [];
    });
    if (!resolved.length) { options.onDiagnostic?.("IPC_MODEL_NO_MATCH"); return []; }
    options.onDiagnostic?.("IPC_MODEL_FALLBACK");
    if (!catalog) options.onDiagnostic?.("IPC_MODEL_UNVERIFIED");
    return resolved;
  } catch (error) {
    signal?.throwIfAborted();
    options.onDiagnostic?.(error instanceof IpcDiagnosticError ? error.diagnosticCode : "IPC_MODEL_FAILED");
    return [];
  }
}
