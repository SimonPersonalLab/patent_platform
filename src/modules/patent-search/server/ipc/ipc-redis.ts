import { Redis } from "ioredis";
import type { IpcMeanings } from "../../contracts/ipc";
import { IpcDiagnosticError, ipcFailureCode } from "./diagnostics";

type MeaningReader = { hmget(key: string, ...fields: string[]): Promise<(string | null)[]> };
type RedisState = {
  connection?: { url: string; client: Redis };
  catalog?: { key: string; expires: number; entries: Promise<IpcEntry[]> };
};
const shared = globalThis as typeof globalThis & { patentIpcRedis?: RedisState };
const state = shared.patentIpcRedis ??= {};

function getRedis(): Redis {
  if ((process.env.CLASSIFICATION_STORE || "redis") !== "redis")
    throw new IpcDiagnosticError("IPC_STORE_INVALID");
  const url = process.env.REDIS_URL;
  if (!url) throw new IpcDiagnosticError("IPC_REDIS_NOT_CONFIGURED");
  const { connection } = state;
  if (!connection || connection.url !== url || connection.client.status === "end") {
    connection?.client.disconnect();
    const offlineBuild = process.env.IPC_OFFLINE_VECTOR_BUILD === "1";
    const client = new Redis(url, {
      lazyConnect: true,
      connectTimeout: offlineBuild ? 15_000 : 2000,
      commandTimeout: offlineBuild ? 30_000 : 3000,
      maxRetriesPerRequest: 1, retryStrategy: () => null,
    });
    // 连接错误由查询调用者处理，不在日志中暴露连接地址或认证信息。
    client.on("error", () => undefined);
    state.connection = { url, client };
    return client;
  }
  return connection.client;
}

export function ipcVectorStore() {
  const key = process.env.IPC_REDIS_VECTOR_KEY?.trim();
  if (!key) return undefined;
  if (key === (process.env.IPC_REDIS_KEY || "classifications:ipc")) throw new Error("IPC 向量键必须与字典键不同");
  return { key, redis: getRedis() };
}

const normalize = (code: string) => code.replace(/\s+/g, "").replace(/\(\d{4}\.\d{2}\)$/, "").toUpperCase();

type IpcEntry = { code: string; description: string; ancestors?: string; searchText: string; text: string };
type IpcDictionaryEntry = {
  description: string;
  parentCode?: string;
  details: string[];
};
const ipcCodePattern = /^[A-HY](?:\d{2}(?:[A-Z](?:\d{1,4}\/\d{2,6})?)?)?$/;

function parseIpcEntry(code: string, value: string | null): IpcDictionaryEntry | undefined {
  if (!value) return;
  try {
    const record = JSON.parse(value);
    const storedCode = record?.code_norm || record?.code;
    if (typeof storedCode === "string" && normalize(storedCode) !== code) return;
    const description = typeof record?.title_zh === "string" ? record.title_zh.trim() : "";
    const details = [record?.description_zh, record?.title_en]
      .filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
    const storedParent = record?.parent_code_norm || record?.parent_code;
    const parent = typeof storedParent === "string" ? normalize(storedParent) : "";
    // 只有小组可能有额外的中间层。忽略跨大组的错误指针，避免混入其他分类的解释。
    const parentCode = code.includes("/") && !code.endsWith("/00") &&
      parent.startsWith(code.slice(0, code.indexOf("/") + 1)) && ipcCodePattern.test(parent)
      ? parent : undefined;
    return { description, details, parentCode };
  } catch {
    // 单条格式异常不影响其他分类号。
    return;
  }
}

function structuralParent(code: string): string {
  if (code.length <= 4) return code.slice(0, code.length === 4 ? 3 : code.length === 3 ? 1 : 0);
  const [group, subgroup] = code.split("/");
  return subgroup === "00" ? code.slice(0, 4) : group + "/00";
}

function semanticTitle(title: string) {
  return title.replace(/^[A-HY]部\s*[—–－-]+\s*/, "")
    .replace(/（[^（）]*）|\([^()]*\)/g, "").trim();
}

function hierarchyPath(code: string, entries: Map<string, IpcDictionaryEntry>) {
  const path: { code: string; description: string }[] = [];
  const visited = new Set<string>();
  for (let current = code; current && !visited.has(current);) {
    visited.add(current);
    const entry = entries.get(current);
    if (entry?.description) path.unshift({ code: current, description: entry.description });
    const parent = entry?.parentCode;
    current = parent && entries.has(parent) && !visited.has(parent)
      ? parent
      : structuralParent(current);
  }
  return path;
}


export function readIpcCatalog(refresh = false): Promise<IpcEntry[]> {
  const hash = process.env.IPC_REDIS_KEY || "classifications:ipc";
  const version = process.env.IPC_DICTIONARY_VERSION?.trim();
  const key = JSON.stringify([process.env.REDIS_URL, process.env.CLASSIFICATION_STORE, hash, version]);
  const { catalog } = state;
  if (!refresh && catalog?.key === key && catalog.expires > Date.now()) return catalog.entries;
  const entries = loadIpcCatalog(hash).then(async fresh => {
    if (catalog?.key !== key) return fresh;
    // HSCAN 遍历次序可能变化。内容未变就保留原对象，让文字索引和向量继续复用。
    const previous = await catalog.entries;
    if (previous.length !== fresh.length) return fresh;
    const byCode = new Map(previous.map(item => [item.code, item.text]));
    return fresh.every(item => byCode.get(item.code) === item.text) ? previous : fresh;
  }).catch(error => { throw new IpcDiagnosticError(ipcFailureCode(error, "redis")); });
  // 只对显式声明为不可变版本的字典免除定期全量扫描。
  state.catalog = { key, expires: version ? Infinity : Date.now() + 300_000, entries };
  void entries.catch(() => { if (state.catalog?.entries === entries) state.catalog = undefined; });
  return entries;
}

async function loadIpcCatalog(hash: string): Promise<IpcEntry[]> {
  const redis = getRedis();
  const entries = new Map<string, IpcDictionaryEntry>();
  let cursor = "0";
  const offlineBuild = process.env.IPC_OFFLINE_VECTOR_BUILD === "1";
  const deadline = Date.now() + (offlineBuild ? 300_000 : 10_000);
  let scanned = 0;
  do {
    if (Date.now() >= deadline) throw new IpcDiagnosticError("IPC_REDIS_TIMEOUT");
    const [next, fields] = await redis.hscan(hash, cursor, "COUNT", offlineBuild ? 1000 : 2000);
    cursor = next;
    for (let index = 0; index + 1 < fields.length; index += 2) {
      scanned++;
      const code = normalize(fields[index]);
      if (!ipcCodePattern.test(code)) continue;
      const entry = parseIpcEntry(code, fields[index + 1]);
      if (entry?.description) entries.set(code, entry);
    }
  } while (cursor !== "0");
  const candidates = [...entries].filter(([code]) => code.length >= 4);
  if (!candidates.length) throw new IpcDiagnosticError(scanned ? "IPC_DICTIONARY_INVALID" : "IPC_DICTIONARY_EMPTY");
  return candidates.map(([code, { description, details }]) => {
    const path = hierarchyPath(code, entries);
    const titles = path.map(({ description: title }) => semanticTitle(title) || title);
    const ancestors = [...new Set(titles.slice(0, -1))].join("；") || undefined;
    const searchText = [...new Set(titles), ...details].join("；").slice(0, 500);
    const fullPath = path.map(({ code: symbol, description: title }) => `${symbol} ${title}`).join(" → ");
    const text = [fullPath, ...details].join("\n");
    return { code, description, ancestors, searchText, text };
  });
}

/** 先批量读取可由编号确定的层级，再按字典中的父级指针逐层补齐嵌套小组。 */
export async function getIPCChineseMeanings(
  codes: string[],
  reader?: MeaningReader,
): Promise<IpcMeanings> {
  const normalized = [...new Set(codes.map(normalize).filter(code =>
    ipcCodePattern.test(code) || /^[A-HY]\d{2}[A-Z]\d{1,4}$/.test(code),
  ))];
  const descriptions: Record<string, string> = {};
  const ancestors: IpcMeanings["ancestors"] = {};
  const entries = new Map<string, IpcDictionaryEntry>();
  const requested = new Set(normalized);
  for (const code of normalized) {
    for (let parent = structuralParent(code); parent; parent = structuralParent(parent))
      requested.add(parent);
  }

  const hash = process.env.IPC_REDIS_KEY || "classifications:ipc";
  let batch = [...requested];
  // 限制异常数据的回溯次数，同一批分类号共享上级记录，缺失记录也只查一次。
  for (let depth = 0; batch.length && depth < 16; depth++) {
    const values = await (reader || getRedis()).hmget(hash, ...batch);
    const next: string[] = [];
    batch.forEach((code, index) => {
      const entry = parseIpcEntry(code, values[index]);
      if (!entry) return;
      entries.set(code, entry);
      const parent = entry.parentCode;
      if (parent && !requested.has(parent)) {
        requested.add(parent);
        next.push(parent);
      }
    });
    batch = next;
  }
  for (const code of normalized) {
    const description = entries.get(code)?.description;
    if (description) descriptions[code] = description;
    ancestors[code] = hierarchyPath(code, entries).filter(item => item.code !== code);
  }
  return { descriptions, ancestors };
}
