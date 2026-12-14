import { operationSignal } from "@/infrastructure/operations/cancellation";
import { ipcVectorStore, readIpcCatalog } from "./ipc-redis";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { IpcDiagnosticError, ipcFailureCode, type IpcDiagnosticCode } from "./diagnostics";

function terms(text: string) {
  text = text.replace(/(?:散热|降温)/g, "冷却").replace(/蓄电池/g, "电池");
  const tokens = new Set(text.toLowerCase().match(/[a-z][a-z0-9-]+/g) || []);
  for (const run of text.match(/\p{Script=Han}+/gu) || [])
    for (let index = 0; index + 1 < run.length; index++) tokens.add(run.slice(index, index + 2));
  return tokens;
}

async function embed(texts: string[], signal?: AbortSignal) {
  const env = process.env;
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  if (!model || !base || /^your-/i.test(model)) return undefined;
  const key = env.PATENT_EMBEDDING_API_KEY || env.OPENAI_EMBEDDING_API_KEY || env.OPENAI_API_KEY || "not-required";
  const maxAttempts = process.env.IPC_OFFLINE_VECTOR_BUILD === "1" ? 5 : 1;
  const url = base.replace(/\/+$/, "") + "/embeddings";
  let response: Response | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeout = AbortSignal.timeout(8000);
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
  if (!response.ok) throw new IpcDiagnosticError([401, 403].includes(response.status) ? "IPC_VECTOR_AUTH" : "IPC_VECTOR_HTTP");
  let data: unknown;
  try { data = (await response.json()).data; } catch { throw new IpcDiagnosticError("IPC_VECTOR_FORMAT"); }
  if (!Array.isArray(data) || data.length !== texts.length) throw new IpcDiagnosticError("IPC_VECTOR_FORMAT");
  const vectors = Array.from({ length: texts.length }, (_, index) => data.find(item => item?.index === index)?.embedding);
  if (vectors.some(value => !unitVector(value)) || vectors.some(value => value.length !== vectors[0].length)) throw new IpcDiagnosticError("IPC_VECTOR_FORMAT");
  return vectors;
}

function unitVector(value: unknown) {
  if (!Array.isArray(value) || !value.length || !value.every(Number.isFinite)) return undefined;
  const norm = Math.sqrt(value.reduce((sum, n) => sum + n * n, 0));
  return norm > 0 && Number.isFinite(norm) ? Float32Array.from(value, n => n / norm) : undefined;
}

type Catalog = Awaited<ReturnType<typeof readIpcCatalog>>;
type VectorEntry = { text: string; vector: Float32Array };
let index: { key: string; catalog: Catalog; vectors: Map<string, VectorEntry>; building: Promise<void>; retryAt: number; failure?: IpcDiagnosticCode } | undefined;
const batchSize = 20;

function vectorField(entry: Catalog[number], modelKey: string) {
  return createHash("sha256").update(JSON.stringify([modelKey, entry.code, entry.text])).digest("hex");
}

type BuildOptions = { concurrency?: number; onProgress?: (ready: number, total: number) => void };

async function loadVectors(catalog: Catalog, modelKey: string, vectors: Map<string, VectorEntry>, stagingKey?: string, options: BuildOptions = {}) {
  const store = ipcVectorStore();
  if (stagingKey && !store) throw new Error("请配置 IPC_REDIS_VECTOR_KEY");
  const pending = catalog.filter(entry => !vectors.has(entry.code));
  async function loadBatch(offset: number) {
    const batch = pending.slice(offset, offset + batchSize);
    const fields = batch.map(entry => vectorField(entry, modelKey));
    const staged: string[] = [];
    if (store) {
      const values = await store.redis.hmget(store.key, ...fields);
      for (const [i, entry] of batch.entries()) {
        try {
          const vector = unitVector(JSON.parse(values[i] || "null"));
          if (vector) {
            vectors.set(entry.code, { text: entry.text, vector });
            if (stagingKey && values[i]) staged.push(fields[i], values[i]);
          }
        } catch { /* 损坏的缓存项按缺失处理。 */ }
      }
    }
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
        if (stagingKey) staged.push(vectorField(entry, modelKey), JSON.stringify(result[i]));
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
  const workers = Math.min(16, Math.max(1, Math.floor(options.concurrency || 1)));
  const results = await Promise.allSettled(Array.from({ length: workers }, async () => {
    try {
      while (!failed && nextOffset < pending.length) {
        const offset = nextOffset;
        nextOffset += batchSize;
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

function embeddingKey() {
  const env = process.env;
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  const base = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  if (!model || !base || /^your-/i.test(model)) return undefined;
  return JSON.stringify([base.replace(/\/+$/, ""), model, env.PATENT_EMBEDDING_VERSION]);
}

export async function checkIpcVectors() {
  const key = embeddingKey();
  if (!key) throw new Error("请配置 Embedding 模型及地址");
  const store = ipcVectorStore();
  if (!store) throw new Error("请配置 IPC_REDIS_VECTOR_KEY");
  const catalog = await readIpcCatalog();
  let ready = 0;
  for (let offset = 0; offset < catalog.length; offset += batchSize) {
    const fields = catalog.slice(offset, offset + batchSize).map(entry => vectorField(entry, key));
    for (const value of await store.redis.hmget(store.key, ...fields)) {
      try {
        if (value && unitVector(JSON.parse(value))) ready++;
      } catch { /* 无法解析的缓存项按缺失处理。 */ }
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
  const key = embeddingKey();
  if (!key) return undefined;
  if (index?.key === key && index.catalog === catalog && Date.now() < index.retryAt) return index;
  const vectors = new Map<string, VectorEntry>();
  if (index?.key === key) for (const entry of catalog) {
    const cached = index.vectors.get(entry.code);
    if (cached?.text === entry.text) vectors.set(entry.code, cached);
  }
  const next: NonNullable<typeof index> = { key, catalog, vectors, building: Promise.resolve(), retryAt: Infinity };
  index = next;
  next.building = loadVectors(catalog, key, vectors).catch(error => { next.failure = ipcFailureCode(error, "vector"); next.retryAt = Date.now() + 60_000; });
  return next;
}

function cosine(left?: Float32Array, right?: Float32Array) {
  if (!left || !right || left.length !== right.length) return 0;
  let score = 0;
  for (let i = 0; i < left.length; i++) score += left[i] * right[i];
  return score;
}

type RecommendOptions = { signal?: AbortSignal; onDiagnostic?: (code: IpcDiagnosticCode) => void };
async function recommendDictionaryIpc(topic: string, maxCount: number, options: RecommendOptions, onCatalog: (catalog: Catalog) => void) {
  const caller = operationSignal();
  const signal = options.signal && caller ? AbortSignal.any([options.signal, caller]) : options.signal || caller;
  signal?.throwIfAborted();
  const query = topic.trim().slice(0, 2000);
  const tokens = terms(query);
  if (!tokens.size || maxCount <= 0) { options.onDiagnostic?.("IPC_NO_QUERY_TERMS"); return []; }
  const catalog = await readIpcCatalog();
  onCatalog(catalog);
  signal?.throwIfAborted();
  const corpus = startIndex(catalog);
  if (!corpus) options.onDiagnostic?.("IPC_VECTOR_NOT_CONFIGURED");
  let queryVector: Float32Array | undefined;
  if (corpus) try {
    queryVector = unitVector((await embed([query], signal))?.[0]);
  } catch (error) { signal?.throwIfAborted(); options.onDiagnostic?.(ipcFailureCode(error, "vector")); }
  signal?.throwIfAborted();
  if (corpus?.failure) options.onDiagnostic?.(corpus.failure);
  else if (corpus && corpus.vectors.size < catalog.length) options.onDiagnostic?.("IPC_VECTOR_BUILDING");
  if (queryVector && corpus && [...corpus.vectors.values()].some(entry => entry.vector.length !== queryVector.length)) options.onDiagnostic?.("IPC_VECTOR_FORMAT");
  const qualifiedTitleHits = new Set<string>();
  const matches = catalog.flatMap(entry => {
    const title = terms(entry.description);
    const context = terms(entry.searchText);
    const ancestors = terms(entry.ancestors ?? "");
    const titleHits: string[] = [];
    let hierarchyHit = false;
    let lexical = 0;
    for (const token of tokens) {
      if (title.has(token)) {
        titleHits.push(token);
        lexical += 1;
      } else {
        if (ancestors.has(token)) hierarchyHit = true;
        if (context.has(token)) lexical += 0.35;
      }
    }
    const semantic = cosine(queryVector, corpus?.vectors.get(entry.code)?.vector);
    // 词面与向量独立纳入候选，词面全无命中也可由向量召回。
    if (!lexical && semantic < 0.55) return [];
    if (hierarchyHit) for (const token of titleHits) qualifiedTitleHits.add(token);
    return [{ entry, hierarchyHit, titleHits, score: lexical / tokens.size + Math.max(0, semantic) }];
  });
  // 同名条目有层级佐证时，排除仅命中相同标题词的其他分支。
  const candidates = matches.filter(({ hierarchyHit, titleHits }) =>
    hierarchyHit || !titleHits.length || titleHits.some(token => !qualifiedTitleHits.has(token)),
  ).sort((a, b) => b.score - a.score || a.entry.code.localeCompare(b.entry.code));
  if (!candidates.length) options.onDiagnostic?.("IPC_NO_MATCH");
  return candidates.slice(0, Math.min(10, maxCount)).map(({ entry: { code, description } }) => ({ code, description }));
}

export async function recommendIPC(topic: string, maxCount = 5, options: RecommendOptions = {}) {
  const caller = operationSignal();
  const signal = caller && options.signal ? AbortSignal.any([caller, options.signal]) : caller || options.signal;
  signal?.throwIfAborted();
  if (!terms(topic).size || maxCount <= 0) { options.onDiagnostic?.("IPC_NO_QUERY_TERMS"); return []; }
  const count = Math.min(10, Math.floor(maxCount));
  let catalog: Catalog | undefined;
  try {
    const items = await recommendDictionaryIpc(topic, count, { ...options, signal }, value => { catalog = value; });
    if (items.length) return items;
  } catch (error) {
    signal?.throwIfAborted();
    options.onDiagnostic?.(ipcFailureCode(error, "redis"));
  }
  try {
    const { recommendModelIpc } = await import("./model-recommendation");
    const items = await recommendModelIpc(topic, count, signal);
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
