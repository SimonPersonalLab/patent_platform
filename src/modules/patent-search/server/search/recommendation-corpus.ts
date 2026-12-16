import { getPatentSearchConfig } from "./config";
import { createSearchRequest } from "./client";
import { normalizeIpc } from "../../domain/query";
import type { Json } from "../../contracts/opensearch";

type Hit = {
  _id: string; _score?: number;
  _source?: { title?: string; abstract?: string; family_id?: string; patent_id?: string; ipc_codes?: string[] };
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

// 统计只能使用完整的响应。断网、超时和缺失索引不等于零命中。
async function search(body: Json, signal?: AbortSignal) {
  signal?.throwIfAborted();
  try {
    const config = getPatentSearchConfig();
    if (!config) return;
    const request = createSearchRequest({ ...config, timeoutMs: Math.min(config.timeoutMs, 2500) }, signal);
    const result = await request(config.textIndex + "/_search", { timeout: "2s", ...body }) as SearchResult;
    if (Array.isArray(result.hits?.hits)) return result;
  } catch { signal?.throwIfAborted(); }
}

export type IpcSupport = { count: number; score: number };
export function summarizePatents(hits: Hit[]) {
  const seen = new Set<string>();
  const titles: string[] = [];
  const support = new Map<string, IpcSupport>();
  let mass = 0;
  let families = 0;
  const best = Math.max(...hits.map(hit => hit._score || 0), 1);
  for (const hit of hits) {
    const source = hit._source;
    if (!source) continue;
    const id = source.family_id ? "f:" + source.family_id : source.patent_id || hit._id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (source.family_id) families++;
    if (source.title) titles.push(source.title);
    const codes = new Set((source.ipc_codes || []).map(normalizeIpc).filter(code => /^[A-HY]\d{2}[A-Z](?:\d{1,4}\/\d{2,6})?$/.test(code)));
    const weight = Math.max(.05, (hit._score || 0) / best);
    mass += weight;
    for (const code of codes) {
      const value = support.get(code) || { count: 0, score: 0 };
      value.count++;
      value.score += weight / Math.sqrt(codes.size);
      support.set(code, value);
    }
    if (seen.size >= 50) break;
  }
  for (const value of support.values()) value.score = Math.min(1, value.score / (mass || 1));
  return { support, titles, size: seen.size, families };
}
export type Neighbors = ReturnType<typeof summarizePatents>;

export async function similarPatents(words: string[], feature: string, signal?: AbortSignal) {
  const terms = unique(words).slice(0, 10);
  if (!terms.length) return;
  // 必须命中当前检索对象。特征只参与排序，不预先按待推荐的 IPC 过滤。
  const clauses = terms.map(word => word.length <= 15 ? phrase(word) : {
    multi_match: { query: word.slice(0, 240), fields, minimum_should_match: "50%" },
  });
  const result = await search({
    size: 75, _source: ["title", "ipc_codes", "patent_id", "family_id"],
    query: { bool: { must: [any(clauses)], should: feature ? [
      { multi_match: { query: feature.slice(0, 400), fields: ["title^3", "abstract"], boost: .5 } },
    ] : [] } },
  }, signal);
  if (!result) return;
  const neighbors = summarizePatents(result.hits.hits);
  // 对全库中常见的分类降权。只统计靠前的候选，限制每次查询的开销。
  const codes = [...neighbors.support].sort((a,b) => b[1].score - a[1].score).slice(0, 24).map(([code]) => code);
  if (codes.length) {
    const stats = await search({ size: 0, track_total_hits: true,
      aggs: { popular: { terms: { field: "ipc_codes", include: codes, size: codes.length } } },
    }, signal);
    const popular = stats?.aggregations?.popular as unknown as { buckets: { key: string; doc_count: number }[] } | undefined;
    if (stats?.hits.total?.relation === "eq" && popular?.buckets) {
      for (const { key, doc_count } of popular.buckets) {
        const value = neighbors.support.get(key);
        if (value) value.score *= 1 - Math.sqrt(doc_count / Math.max(1, stats.hits.total.value));
      }
    }
  }
  return neighbors;
}

export type WordCounts = {
  documents: number; title: number; abstract: number; claims: number;
  together: number; additional: number; domain?: number; population: number;
};
export async function wordCounts(words: string[], core: string[], domain: string[], signal?: AbortSignal) {
  if (!words.length || !core.length) return;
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
    if (scope) filters.domain = all([match, scope]);
    for (const [name, filter] of Object.entries(filters)) aggs[name + i] = { filter };
  }
  const result = await search({ size: 0, track_total_hits: true, aggs }, signal);
  if (!result?.aggregations || result.hits.total?.relation !== "eq" || !result.hits.total.value) return;
  const buckets = result.aggregations;
  if (Object.keys(aggs).some(key => !Number.isFinite(buckets[key]?.doc_count))) return;
  const counts = new Map<string, WordCounts>();
  words.forEach((word, i) => {
    const count = (name: string) => buckets[name + i].doc_count;
    counts.set(word, { documents: count("documents"), title: count("title"), abstract: count("abstract"),
      claims: count("claims"), together: count("together"), additional: count("documents") - count("together"),
      domain: scope ? count("domain") : undefined, population: result.hits.total.value });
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
