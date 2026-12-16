import { isNonEntityKeyword } from "../../../domain/keyword-policy";
import { isKeywordExpansionCandidate } from "@/modules/report/server/services/feature-query-preparation/keyword-policy";
import { getIPCChineseMeanings } from "../../ipc/ipc-redis";
import { embed } from "../../ipc/recommendation";
import { similarPatents, wordCounts, type WordCounts } from "../../search/recommendation-corpus";

export type Candidate = { term: string; relation: string };
export type WordEvidence = {
  sources: string[]; score: number; similarity?: number; counts?: WordCounts; domain: string[];
};
const normalize = (term: string) => term.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function phrases(texts: string[], minOccurrences: number) {
  const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  const counts = new Map<string, number>();
  for (const text of texts) {
    const seen = new Set<string>();
    let previous = "";
    for (const { segment, isWordLike } of segmenter.segment(text.slice(0, 200))) {
      if (!isWordLike || !/^[\p{Script=Han}a-zA-Z]{2,10}$/u.test(segment) ||
        /^(一种|发明|新型|制造|制备|技术|具有|相关|及其|用于|包含|以及|使用|实用|实现|提供|其他|包括|通过|能够|属于|涉及)$/.test(segment)) {
        previous = "";
        continue;
      }
      if (previous && previous.length + segment.length <= 10) seen.add(previous + segment);
      seen.add(segment);
      previous = segment;
    }
    for (const word of seen) counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts].filter(([,count]) => count >= minOccurrences)
    .sort(([a,x], [b,y]) => y - x || b.length - a.length).map(([word]) => word);
}

async function similarities(feature: string, words: string[], signal?: AbortSignal) {
  const result = new Map<string, number>();
  if (!words.length) return result;
  const timeout = AbortSignal.timeout(4500);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const inputs = [feature, ...words];
    const vectors: number[][] = [];
    for (let i = 0; i < inputs.length; i += 10) {
      const batch = await embed(inputs.slice(i, i + 10), deadline);
      if (!batch) return result;
      vectors.push(...batch);
    }
    const [query, ...items] = vectors;
    const norm = (vec: number[]) => Math.sqrt(vec.reduce((sum,n) => sum + n * n, 0));
    const denominator = norm(query);
    items.forEach((vec,i) => {
      if (vec.length === query.length) result.set(words[i], clamp(
        vec.reduce((sum,n,j) => sum + n * query[j], 0) / (norm(vec) * denominator)));
    });
  } catch { signal?.throwIfAborted(); }
  return result;
}

export function scoreWord({ counts, similarity, sources }: Omit<WordEvidence, "score" | "domain">) {
  const factors: [number, number][] = [[.10, sources.includes("IPC 词典") ? 1 : sources.includes("模型") ? .8 : .5]];
  if (similarity !== undefined) factors.push([.30, similarity]);
  if (counts) {
    const { documents, together, population, domain } = counts;
    // 对极少出现的词做平滑，零命中不能获得最高区分度。
    const specificity = Math.log((population + 1) / (documents + 1)) / Math.log(population + 1);
    factors.push([.25, specificity * Math.min(1, documents / 3)], [.20, together / (documents + 2)]);
    if (domain !== undefined) factors.push([.15, domain / (documents + 2)]);
  }
  return Math.round(1000 * factors.reduce((s,[w,v]) => s+w*clamp(v), 0) / factors.reduce((s,[w]) => s+w, 0)) / 1000;
}

export async function rankExpansions(core: string[], feature: string, candidates: Candidate[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const nearby = await similarPatents(core, feature, signal);
  const codes = [...(nearby?.support || [])].filter(([,vote]) => vote.count >= 2)
    .sort((a,b) => b[1].score - a[1].score).slice(0, 5).map(([code]) => code);
  const domain = [...new Set(codes.map(code => code.slice(0, 4)))].slice(0, 3);
  const dictionary = codes.length && process.env.REDIS_URL
    ? await getIPCChineseMeanings(codes).catch(() => undefined) : undefined;
  const excluded = new Set(core.map(normalize));
  const entries = new Map<string, Candidate & { sources: string[] }>();
  const add = ({ term, relation }: Candidate, source: string) => {
    const key = normalize(term);
    if (!key || excluded.has(key) || isNonEntityKeyword(term) || !isKeywordExpansionCandidate(core[0], term) ||
        /["*\r\n]/u.test(term)) return false;
    const existing = entries.get(key);
    if (existing) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
      return false;
    }
    entries.set(key, { term, relation, sources: [source] });
    return true;
  };
  for (const candidate of candidates.slice(0, 20)) add(candidate, "模型");
  for (const [source, words] of [
    ["相似专利", phrases(nearby?.titles || [], 2)],
    ["IPC 词典", phrases(Object.values(dictionary?.descriptions || {}), 1)],
  ] as const) {
    let added = 0;
    for (const term of words) if (add({ term, relation: "RELATED" }, source) && ++added === 4) break;
  }
  const words = [...entries.values()].map(item => item.term);
  const [stats, semantic] = await Promise.all([
    wordCounts(words, core, domain, signal),
    similarities([core.join("、"), feature].filter(Boolean).join("\n").slice(0,2000), words, signal),
  ]);
  signal?.throwIfAborted();
  return [...entries.values()].map(({term, relation, sources}) => {
    const evidence = { sources, domain, similarity: semantic.get(term), counts: stats?.get(term) };
    return { term, relation, evidence: { ...evidence, score: scoreWord(evidence) } };
  }).filter(({ evidence }) => evidence.sources.includes("模型") || (evidence.counts?.documents ?? 1) > 0)
    .sort((a,b) => b.evidence.score - a.evidence.score);
}
