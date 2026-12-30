import { getPatentSearchConfig } from "./config";
import { createSearchRequest } from "./client";
import { searchPatentVectors } from "./vector";
import { isTokenHubVL } from "@/infrastructure/ai/tokenhub-embedding";
import { normalizeIpc } from "../../domain/query";
import type { Json } from "../../contracts/opensearch";

type Hit = {
  _id: string; _score?: number;
  semantic?: boolean;
  _source?: { title?: string; abstract?: string; family_id?: string; patent_id?: string; ipc_codes?: string[]; content_version?: string };
};
type Bucket = { doc_count: number; sample?: { hits: { hits: Hit[] } } };
type SearchResult = {
  hits: { total: { value: number; relation: string }; hits: Hit[] };
  aggregations?: Record<string, Bucket>;
};

const fields = ["title^4", "abstract^2", "claims_text"];
const phrase = (query: string) => ({ multi_match: { query, fields, type: "phrase" } });
const any = (should: Json[]) => ({ bool: { should, minimum_should_match: 1 } });
const all = (filter: Json[]) => ({ bool: { filter } });
const inIpc = (code: string) => ({ prefix: { ipc_codes: normalizeIpc(code) } });
const unique = (words: string[]) => [...new Set(words.map(x => x.trim()).filter(Boolean))];

// 复测题来自库内时，所有相似文献、热门分类和词频统计都排除题目及可识别的同族。
export type Exclusion = { id?: string; patentId?: string; familyId?: string };
function excluding(query: Json, exclude?: Exclusion): Json {
  const must_not = [];
  if (exclude?.id) must_not.push({ ids: { values: [exclude.id] } });
  if (exclude?.patentId) must_not.push({ term: { patent_id: exclude.patentId } });
  if (exclude?.familyId) must_not.push({ term: { family_id: exclude.familyId } });
  return must_not.length ? { bool: { must: [query], must_not } } : query;
}

// 统计只能使用完整的响应。断网、超时和缺失索引不等于零命中。
async function search(body: Json, signal?: AbortSignal, offline = false) {
  signal?.throwIfAborted();
  try {
    const config = getPatentSearchConfig();
    if (!config) return;
    const request = createSearchRequest({ ...config, timeoutMs: offline ? 15000 : Math.min(config.timeoutMs, 2500) }, signal);
    const result = await request(config.textIndex + "/_search", { timeout: offline ? "12s" : "2s", ...body }) as SearchResult;
    if (Array.isArray(result.hits?.hits)) return result;
  } catch { signal?.throwIfAborted(); }
}

export type IpcSupport = { count: number; score: number };
export function summarizePatents(hits: Hit[]) {
  const seen = new Set<string>();
  const titles: string[] = [];
  const passages: string[] = [], ids: string[] = [];
  let semanticSample = 0;
  const support = new Map<string, IpcSupport>();
  const subclasses = new Map<string, number>();
  let mass = 0;
  let families = 0;
  const best = Math.max(...hits.map(hit => hit._score || 0), 1);
  for (const hit of hits) {
    const source = hit._source;
    if (!source) continue;
    const id = source.family_id ? "f:" + source.family_id : source.patent_id || hit._id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (hit.semantic) semanticSample++;
    if (source.patent_id) ids.push(source.patent_id);
    if (source.abstract) passages.push(source.abstract.slice(0, 400));
    if (source.family_id) families++;
    if (source.title) titles.push(source.title);
    const codes = new Set((source.ipc_codes || []).map(normalizeIpc).filter(code => /^[A-HY]\d{2}[A-Z](?:\d{1,4}\/\d{2,6})?$/.test(code)));
    const weight = Math.max(.05, (hit._score || 0) / best);
    mass += weight;
    for (const prefix of new Set([...codes].map(code => code.slice(0,4))))
      subclasses.set(prefix, (subclasses.get(prefix) || 0) + 1);
    for (const code of codes) {
      const value = support.get(code) || { count: 0, score: 0 };
      value.count++;
      value.score += weight / Math.sqrt(codes.size);
      support.set(code, value);
    }
    if (seen.size >= 50) break;
  }
  for (const value of support.values()) value.score = Math.min(1, value.score / (mass || 1));
  return { support, titles, size: seen.size, families, semanticSample, passages, ids, subclasses };
}
export type Neighbors = ReturnType<typeof summarizePatents>;

const evidenceFields = ["title", "abstract", "ipc_codes", "patent_id", "family_id", "content_version"];

// 复用推荐请求的特征向量。以当前文本版本为准，先剔除自身、同族和失效索引，再判断邻居质量。
async function semanticNeighbors(text: string, vector: number[] | undefined, signal?: AbortSignal, exclude?: Exclusion, required = false) {
  if (required && vector?.length !== 4096) throw new Error("缺少 4096 维查询向量");
  if (!vector?.length) return [];
  const config = getPatentSearchConfig();
  if (required && !config?.vectorEnabled) throw new Error("语义检索未启用");
  if (!config?.vectorEnabled) return [];
  const bounded = { ...config, vectorTopK: Math.min(50, config.vectorTopK), timeoutMs: required ? 15000 : Math.min(2000, config.timeoutMs) };
  const found = await searchPatentVectors({ keywords: [text] }, bounded,
    createSearchRequest(bounded, signal), async () => vector);
  if (required && found.status !== "ready") throw new Error("向量索引不可用");
  if (!found.ids.length) return [];
  const current = await search({
    size: found.ids.length, _source: evidenceFields,
    query: excluding({ terms: { patent_id: found.ids } }, exclude),
  }, signal, required);
  if (required && !current) throw new Error("语义结果校验查询失败");
  const byId = new Map(current?.hits.hits.map(hit => [hit._source?.patent_id, hit]));
  // 本地 Lucene cosine 索引的 _score 为 (1 + cosine) / 2。避免无关主题也固定取满 K 篇。
  const tokenHub = isTokenHubVL(config.embeddingModel, config.embeddingUrl);
  const items: Hit[] = [];
  let best = 0;
  for (const id of found.ids) {
    const hit = byId.get(id), score = found.scores?.[id];
    if (!hit?._source?.content_version || hit._source.content_version !== found.versions?.[id] || !score) continue;
    best = Math.max(best, score);
    if (score < best * .94 || score < (tokenHub ? .80 : .75)) continue;
    items.push({ ...hit, semantic: true, _score: score });
  }
  return items;
}

export function combineNeighbors(lexical: Hit[], semantic: Hit[]) {
  if (!semantic.length) return summarizePatents(lexical);
  // 两个索引的原始分数不可直接比较。同一篇双路命中可加分，不能重复投票。
  const merged = new Map<string, Hit>();
  for (const [list, weight] of [[lexical, 1], [semantic, 2]] as const) {
    const best = Math.max(...list.map(h => h._score || 0), .001);
    list.forEach((hit, rank) => {
      const key = hit._source?.patent_id || hit._id;
      const old = merged.get(key);
      const contribution = weight * (hit._score || 0) / best / (1 + rank / 12);
      merged.set(key, { ...hit, _score: contribution + (old?._score || 0) });
    });
  }
  return summarizePatents([...merged.values()].sort((a,b) => b._score! - a._score!));
}

export async function similarPatents(words: string[], feature: string, signal?: AbortSignal, exclude?: Exclusion, strict = false,
  queryVector?: Promise<number[] | undefined>, requireSemantic = false) {
  const terms = unique(words).slice(0, 10);
  if (!terms.length) return;
  // 必须命中当前检索对象。特征只参与排序，不预先按待推荐的 IPC 过滤。
  const clauses = terms.map(word => word.length <= 15 ? phrase(word) : {
    multi_match: { query: word.slice(0, 240), fields, minimum_should_match: "50%" },
  });
  const semantic = queryVector?.then(vector => semanticNeighbors(feature || terms.join(" "), vector, signal, exclude, requireSemantic))
    .catch(() => undefined);
  const result = await search({
    size: 75, _source: evidenceFields,
    query: excluding({ bool: { must: [any(clauses)], should: feature ? [
      { multi_match: { query: feature.slice(0, 400), fields: ["title^3", "abstract"], boost: .5 } },
    ] : [] } }, exclude),
  }, signal, strict);
  const extra = await semantic;
  if (requireSemantic && !extra) return;
  signal?.throwIfAborted();
  if (!result && (strict || !extra?.length)) return;
  const neighbors = combineNeighbors(result?.hits.hits || [], extra || []);
  // 对全库中常见的分类降权。只统计靠前的候选，限制每次查询的开销。
  const codes = [...neighbors.support].sort((a,b) => b[1].score - a[1].score).slice(0, 24).map(([code]) => code);
  if (codes.length) {
    const stats = await search({ size: 0, track_total_hits: true,
      ...(exclude ? { query: excluding({ match_all: {} }, exclude) } : {}),
      aggs: { popular: { terms: { field: "ipc_codes", include: codes, size: codes.length } } },
    }, signal, strict);
    const popular = stats?.aggregations?.popular as unknown as { buckets: { key: string; doc_count: number }[] } | undefined;
    if (strict && (stats?.hits.total?.relation !== "eq" || !popular?.buckets)) return;
    if (stats?.hits.total?.relation === "eq" && popular?.buckets) {
      for (const { key, doc_count } of popular.buckets) {
        const value = neighbors.support.get(key);
        if (value) value.score *= 1 - Math.sqrt(doc_count / Math.max(1, stats.hits.total.value));
      }
    }
  }
  return neighbors;
}

/** 正文不保存在 OpenSearch 的 _source。仅按去重后的相似专利 ID 在本地读取，超时保留标题和摘要。 */
export async function patentPassages(ids: string[], signal?: AbortSignal, exclude?: Exclusion) {
  signal?.throwIfAborted();
  const selected = [...new Set(ids)].filter(id => id !== exclude?.patentId && id !== exclude?.id &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)).slice(0,6);
  if (selected.length < 2 || !process.env.CNIPA_PG_DB) return [];
  try {
    const { getPatentComparisonMaterials } = await import("@/modules/patents/server/repository");
    const { patentPlainText } = await import("./indexing");
    const { withModelDeadline } = await import("@/modules/disclosure/server/model-deadline");
    const materials = await withModelDeadline(() => getPatentComparisonMaterials(selected, 800, ["claims","description"]),
      signal || new AbortController().signal, 1000);
    return [...materials.values()].map(row =>
      [row.claims, row.description].map(text => patentPlainText(text).slice(0, 400)).filter(Boolean).join("。")
    ).filter(Boolean);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}

export type WordCounts = {
  documents: number; title: number; abstract: number; claims: number;
  together: number; additional: number; domain?: number; additionalInDomain?: number; population: number;
};
export async function wordCounts(words: string[], core: string[], domain: string[], signal?: AbortSignal, exclude?: Exclusion, offline = false) {
  if (!words.length || !core.length) return;
  if (!offline) return countBatch(words, core, domain, signal, exclude, false);
  // 离线评测分批统计。失败仅补查该批，缺一批时整题不计分。
  const combined = new Map<string, WordCounts>();
  for (let i = 0; i < words.length; i += 5) {
    const batch = words.slice(i, i + 5);
    const load = () => countBatch(batch, core, domain, signal, exclude, true);
    const counts = await load() ?? await load();
    if (!counts) return;
    for (const [word, count] of counts) combined.set(word, count);
  }
  return combined;
}

async function countBatch(words: string[], core: string[], domain: string[], signal: AbortSignal | undefined,
  exclude: Exclusion | undefined, offline: boolean) {
  const base = any(core.map(phrase));
  const scope = domain.length ? any(domain.map(inIpc)) : undefined;
  const aggs: Json = {};
  for (const [i, word] of words.entries()) {
    const match = phrase(word);
    const filters: Record<string, Json> = {
      documents: match, together: all([match, base]),
      title: { match_phrase: { title: word } }, abstract: { match_phrase: { abstract: word } },
      claims: { match_phrase: { claims_text: word } },
    };
    if (scope) {
      filters.domain = all([match, scope]);
      filters.additionalInDomain = { bool: { filter: [match, scope], must_not: [base] } };
    }
    for (const [name, filter] of Object.entries(filters)) aggs[name + i] = { filter };
  }
  const result = await search({ size: 0, track_total_hits: true, aggs,
    ...(exclude ? { query: excluding({ match_all: {} }, exclude) } : {}),
  }, signal, offline);
  if (!result?.aggregations || result.hits.total?.relation !== "eq" || !result.hits.total.value) return;
  const buckets = result.aggregations;
  if (Object.keys(aggs).some(key => !key.startsWith("additionalInDomain") && !Number.isFinite(buckets[key]?.doc_count))) return;
  const counts = new Map<string, WordCounts>();
  words.forEach((word, i) => {
    const count = (name: string) => buckets[name + i].doc_count;
    counts.set(word, { documents: count("documents"), title: count("title"), abstract: count("abstract"),
      claims: count("claims"), together: count("together"), additional: count("documents") - count("together"),
      domain: scope ? count("domain") : undefined,
      additionalInDomain: scope ? buckets["additionalInDomain" + i]?.doc_count : undefined,
      population: result.hits.total.value });
  });
  return counts;
}

export type Trial = { label: string; formula: string; count: number; inspected: number; matched: number };
export async function trialSearch(groups: string[][], optionalIpc?: string, signal?: AbortSignal) {
  const parts = groups.filter(group => group.length).map(group => ({
    query: any(group.map(phrase)), label: group.length > 1 ? "(" + group.join(" OR ") + ")" : group[0],
  }));
  if (!parts.length) return;
  const plans = [
    { label: "宽泛", clauses: parts.slice(0, 1) },
    ...(parts.length > 1 ? [{ label: "平衡", clauses: parts.slice(0, 2) }] : []),
    ...(parts.length > 2 ? [{ label: "精准", clauses: parts }] : []),
    ...(optionalIpc ? [{ label: parts.length > 2 ? "分类限定" : "精准", clauses: [...parts, {
      query: inIpc(optionalIpc), label: "IPC " + optionalIpc + "*",
    }] }] : []),
  ];
  const aggs = Object.fromEntries(plans.map(({ clauses }, index) => [String(index), {
    filter: all(clauses.map(part => part.query)),
    aggs: { sample: { top_hits: { size: 5, _source: ["title", "abstract"] } } },
  }]));
  const result = await search({ size: 0, query: { bool: {
    must: [parts[0].query], should: parts.slice(1).map(part => part.query),
  } }, aggs }, signal);
  const buckets = result?.aggregations;
  if (!buckets || plans.some((_, i) => !Number.isFinite(buckets[i]?.doc_count))) return;
  return plans.map(({ label, clauses }, i): Trial => {
    const hits = buckets[i].sample?.hits.hits || [];
    const matched = hits.filter(({ _source }) => {
      const text = [_source?.title, _source?.abstract].join(" ").toLowerCase();
      return groups.every(group => group.some(word => text.includes(word.toLowerCase())));
    }).length;
    return { label, formula: clauses.map(item => item.label).join(" AND "), count: buckets[i].doc_count, inspected: hits.length, matched };
  });
}
