import { currentWeights, type RecommendationWeights } from "../../recommendation-weights";
import { isNonEntityKeyword } from "../../../domain/keyword-policy";
import { isKeywordExpansionCandidate } from "@/modules/report/server/services/feature-query-preparation/keyword-policy";
import { getIPCChineseMeanings } from "../../ipc/ipc-redis";
import { recommendationVectors, unitVector } from "../../ipc/recommendation";
import { patentPassages, similarPatents, wordCounts, type WordCounts, type Exclusion } from "../../search/recommendation-corpus";

export type Candidate = { term: string; relation: string; role?: "部件" | "技术手段" | "技术效果" };
export type WordEvidence = {
  sources: string[]; score: number; similarity?: number; counts?: WordCounts; domain: string[];
  coreSimilarity?: number;
  role?: Candidate["role"];
};
const normalize = (term: string) => term.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function phrases(texts: string[], minOccurrences: number) {
  const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
  const counts = new Map<string, number>();
  for (const text of texts) {
    const seen = new Set<string>();
    let previous = "";
    for (const { segment, isWordLike } of segmenter.segment(text.slice(0, 800))) {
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

function similarity(left?: Float32Array, right?: Float32Array) {
  if (!left || !right || left.length !== right.length) return;
  let sum = 0;
  for (let i = 0; i < left.length; i++) sum += left[i] * right[i];
  return clamp(sum);
}

// 两个入口使用不同的关系名。替代表达可能从不与原词同时出现，不能按部件共现率降权。
const equivalent = new Set(["SYNONYM","similarTerms","ENGLISH","englishTerms","ABBREVIATION","abbreviations"]);
const roles = new Map<string, Candidate["role"]>([["componentTerms","部件"],["techniqueTerms","技术手段"],["effectTerms","技术效果"]]);
function relationValue(relation: string) {
  if (relation === "SYNONYM" || relation === "similarTerms") return 1;
  if (equivalent.has(relation)) return .88;
  if (relation === "NARROWER" || relation === "lowerConcepts") return .55;
  if (relation === "BROADER" || relation === "upperConcepts") return .32;
  if (relation === "COORDINATE" || relation === "coordinateTerms") return .18;
  return .4;
}

export function scoreWord({ counts, similarity, coreSimilarity, sources }: Omit<WordEvidence, "score" | "domain">,
  weights = currentWeights().keywords, relation = "RELATED") {
  const substitute = equivalent.has(relation);
  const source = sources.length > 1 ? 1 : sources.includes("模型") ? .75 : .6;
  const factors: [number, number][] = [[weights.source, source], [weights.cooccurrence, relationValue(relation)]];
  if (similarity !== undefined || coreSimilarity !== undefined) {
    const coreShare = substitute ? .6 : .35;
    factors.push([weights.semantic, coreShare * (coreSimilarity ?? similarity!) + (1 - coreShare) * (similarity ?? coreSimilarity!)]);
  }
  if (counts) {
    const { documents, together, population, domain, additional, additionalInDomain } = counts;
    // 小样本库中零词频很常见。证据不足时减少统计项权重，不把缺少语料当作不相关。
    const confidence = Math.min(1, population / 1000);
    const specificity = Math.log((population + 1) / (documents + 1)) / Math.log(population + 1);
    factors.push([weights.specificity * confidence, specificity * Math.min(1, documents / 3)]);
    if (!substitute) factors.push([weights.cooccurrence * confidence, together / (documents + 2)]);
    if (domain !== undefined && documents) {
      const fit = domain / (documents + 2);
      const gain = additionalInDomain !== undefined && additional ? additionalInDomain / (additional + 2) : fit;
      factors.push([weights.domain, substitute ? .35 * fit + .65 * gain : fit]);
    }
  }
  return Math.round(1000 * factors.reduce((s,[w,v]) => s+w*clamp(v), 0) / factors.reduce((s,[w]) => s+w, 0)) / 1000;
}

type WordReplay = (weights: RecommendationWeights["keywords"]) => string[];
export async function rankExpansions(core: string[], feature: string, candidates: Candidate[], signal?: AbortSignal,
  evaluation?: { requireSemantic?: boolean; exclude?: Exclusion; capture: (replay: WordReplay) => void }) {
  signal?.throwIfAborted();
  const focus = core.join("、").normalize("NFKC");
  const topic = [focus, feature].filter(Boolean).join("\n").normalize("NFKC").slice(0,2000);
  const timeout = AbortSignal.timeout(evaluation?.requireSemantic ? 45000 : 4500);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const excluded = new Set(core.map(normalize));
  const entries = new Map<string, Candidate & { sources: string[] }>();
  const add = ({ term, relation, role }: Candidate, source: string) => {
    term = term.trim();
    role ??= roles.get(relation);
    const key = normalize(term);
    if (!key || excluded.has(key) || isNonEntityKeyword(term) || !core.every(word => isKeywordExpansionCandidate(word, term)) ||
        /["*\r\n]/u.test(term)) return false;
    const existing = entries.get(key);
    if (existing) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
      return false;
    }
    entries.set(key, { term, relation: role ? "RELATED" : relation, role, sources: [source] });
    return true;
  };
  for (const candidate of candidates.slice(0, 20)) add(candidate, "模型");
  // 只请求用户输入和模型候选的向量。专利正文中提取的短语在本地做词频、领域验证。
  const generated = [...entries.values()].map(item => item.term);
  const vectors = recommendationVectors([topic, focus], deadline);
  const candidateVectors = recommendationVectors(generated, deadline);
  const nearby = await similarPatents(core, topic, signal, evaluation?.exclude, !!evaluation, vectors.then(x => x.get(topic)), evaluation?.requireSemantic);
  if (evaluation && !nearby) throw new Error("相似专利统计不可用");
  const codes = [...(nearby?.support || [])].filter(([,vote]) => vote.count >= 2)
    .sort((a,b) => b[1].score - a[1].score).slice(0, 5).map(([code]) => code);
  const domain = [...(nearby?.subclasses || [])].filter(([,count]) => count >= 2)
    .sort((a,b) => b[1] - a[1]).slice(0, 3).map(([code]) => code);
  const [dictionary, paragraphs] = await Promise.all([
    codes.length && process.env.REDIS_URL ? getIPCChineseMeanings(codes).catch(() => undefined) : undefined,
    patentPassages(nearby?.ids || [], signal, evaluation?.exclude),
  ]);
  if (evaluation && codes.length && !dictionary) throw new Error("IPC 词典不可用");
  for (const [source, words] of [
    ["相似专利", phrases(nearby?.titles || [], 2)],
    ["专利摘要", phrases(nearby?.passages || [], 2)],
    ["权利要求与说明书", phrases(paragraphs, 2)],
    ["IPC 词典", phrases(Object.values(dictionary?.descriptions || {}), 1)],
  ] as const) {
    let added = 0;
    for (const term of words) {
      if (term.length <= 2 && !entries.has(normalize(term))) continue;
      if (add({ term, relation: "RELATED" }, source) && ++added === 3) break;
    }
  }
  const words = [...entries.values()].map(item => item.term);
  const [stats, semantic, query] = await Promise.all([
    wordCounts(words, core, domain, signal, evaluation?.exclude, !!evaluation),
    candidateVectors, vectors,
  ]);
  signal?.throwIfAborted();
  const context = unitVector(query.get(topic)), main = unitVector(query.get(focus));
  const rows = [...entries.values()].map(({term, relation, sources, role}) => {
    const vector = unitVector(semantic.get(term));
    const evidence = { sources, domain, role, similarity: similarity(context, vector),
      coreSimilarity: similarity(main, vector), counts: stats?.get(term) };
    return { term, relation, evidence };
  }).filter(({ evidence }) => evidence.sources.includes("模型") || (evidence.counts?.documents ?? 1) > 0);
  const order = (weights: RecommendationWeights["keywords"]) => rows.map(({ term, relation, evidence }) => ({
    term, relation, evidence: { ...evidence, score: scoreWord(evidence, weights, relation) },
  })).sort((a,b) => b.evidence.score - a.evidence.score);
  evaluation?.capture(weights => order(weights).map(item => item.term));
  return order(currentWeights().keywords);
}
