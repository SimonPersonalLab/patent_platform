import { technicalProfile } from "@/modules/patent-search/domain/technical-context";
import { currentWeights, type RecommendationWeights } from "../recommendation-weights";
import type { Neighbors } from "../search/recommendation-corpus";
import type { readIpcCatalog } from "./ipc-redis";

type Catalog = Awaited<ReturnType<typeof readIpcCatalog>>;
export type IpcEvidence = {
  code: string; score: number; lexical: number; similarity?: number;
  support?: number; sample?: number; families?: number; parents: string[];
  semanticSample?: number; objectMatch?: boolean; methodMatch?: boolean;
};

const broadTerms = new Set(["控制", "处理", "检测", "测量", "结构", "组件", "部件", "模块", "数据", "连接", "ipc", "cpc"]);
export const specific = (token: string) => !broadTerms.has(token) && !/^[a-z]\d+$/.test(token);

function clean(text: string) {
  // 先区分重量 0.5g 与通信代际 5G，再统一英文大小写。
  return text.replace(/\b\d+(?:\.\d+)?\s*g\b(?!\s*(?:通信|移动|网络|无线|基站))/g, " ").toLowerCase()
    // 标题中的转引（例如“飞机地面设备入 B64F”）不是当前分类的适用对象。
    .replace(/[（(][^（）()]*[a-hy]\d{2}[a-z][^（）()]*[）)]/g, " ")
    // 替换为分隔符，避免在被删词两侧产生不存在的二字词。
    .replace(/本发明|实用新型|技术领域|一种|所述|用于|包括|及其|以及|装置|设备|方法|系统/g, " ")
    .replace(/\b(?:the|for|and|with|of|to|devices?|systems?|methods?)\b/g, " ")
    .replace(/(?:散热|降温)/g, "冷却").replace(/蓄电池/g, "电池");
}

export function terms(input: string) {
  const text = clean(input);
  // 代际、维度缩写可以以数字开头，普通数值和计量单位不作为这类缩写。
  const tokens = new Set(text.match(/\b(?:[2-6]g|[2-4]d)\b|[a-z][a-z0-9-]+/g) || []);
  for (const run of text.match(/\p{Script=Han}+/gu) || [])
    for (let index = 0; index + 1 < run.length; index++) tokens.add(run.slice(index, index + 2));
  return tokens;
}

function cosine(left?: Float32Array, right?: Float32Array) {
  if (!left || !right || left.length !== right.length) return 0;
  let score = 0;
  for (let i = 0; i < left.length; i++) score += left[i] * right[i];
  return score;
}

type Index = {
  rows: { title: string; ancestor: string; details: string; literal: string; meaningful: boolean }[];
  frequencies: Map<string, number>;
  codes: Set<string>;
};
const shared = globalThis as typeof globalThis & { patentIpcLexical?: WeakMap<Catalog, Index> };
const indexes = shared.patentIpcLexical ??= new WeakMap<Catalog, Index>();
// 每个字典版本只分词一次。分隔符保留英文词边界，避免为八万条记录常驻数百万个 Set 元素。
function prepare(catalog: Catalog) {
  const cached = indexes.get(catalog);
  if (cached) return cached;
  const result = emptyIndex();
  for (const entry of catalog) appendEntry(result, entry);
  indexes.set(catalog, result);
  return result;
}

function emptyIndex(): Index {
  return { rows: [], frequencies: new Map(), codes: new Set() };
}
const packed = (tokens: Set<string>) => "|" + [...tokens].join("|") + "|";

function appendEntry({ frequencies, rows, codes }: Index, entry: Catalog[number]) {
  codes.add(entry.code);
  const title = terms(entry.description);
  for (const token of title) frequencies.set(token, (frequencies.get(token) || 0) + 1);
  const ancestor = terms(entry.ancestors || "");
  const details = terms(entry.searchText);
  for (const token of ancestor) details.delete(token);
  for (const token of title) details.delete(token);
  rows.push({ title: packed(title), ancestor: packed(ancestor), details: packed(details),
    literal: clean(entry.description), meaningful: [...title].some(specific) });
}

// 预热期间分段让出事件循环，不阻塞其他接口。请求先完成构建时复用请求的结果。
export async function prepareIpcRanking(catalog: Catalog) {
  if (indexes.has(catalog)) return;
  const result = emptyIndex();
  for (let i = 0; i < catalog.length; i++) {
    appendEntry(result, catalog[i]);
    if (i % 500 === 499) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (indexes.has(catalog)) return;
    }
  }
  indexes.set(catalog, result);
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const semanticScore = (cos: number) => clamp((cos - .35) / .5);
const round = (n: number) => Math.round(n * 1000) / 1000;

export type IpcReplay = (weights: RecommendationWeights["ipc"]) => string[];
type RankingInput = {
  capture?: (replay: IpcReplay) => void;
  words: string[]; tokens: Set<string>; background?: Set<string>; contextText?: string;
  core?: Float32Array; feature?: Float32Array; combination?: Float32Array;
  vectors?: Map<string, { vector: Float32Array }>; nearby?: Neighbors;
};

export function rankIpc(catalog: Catalog, input: RankingInput) {
  const index = prepare(catalog);
  const { nearby, core, feature, combination, vectors } = input;
  const units = [...input.tokens].map(token => ({
    token, key: "|" + token + "|", meaningful: specific(token),
    weight: (specific(token) ? 1 : .2) * (1 + Math.log((catalog.length + 1) / (1 + (index.frequencies.get(token) || 0)))),
  })).sort((a,b) => b.weight - a.weight).slice(0, 48);
  const total = units.reduce((sum,u) => sum + u.weight, 0) || 1;
  const phrases = input.words.map(word => clean(word).trim()).filter(word => word.length > 1);
  const context = [...(input.background || [])].filter(t => specific(t) && !input.tokens.has(t)).slice(0, 48).map(t => "|" + t + "|");
  const { objects, methods } = technicalProfile(input.words, input.contextText || "");
  const qualified = new Set<string>();
  const subjects = new Set<string>();
  let incompatible = false;
  type Match = {
    entry: Catalog[number]; direct: boolean; hierarchy: boolean; titleKey: string; supported: boolean;
    objectMatch: boolean; methodMatch: boolean;
    lexical: number; domain: number; featureScore: number; vote: number; coreScore: number; similarity?: number;
  };
  const matches: Match[] = [];
  for (let i = 0; i < catalog.length; i++) {
    const entry = catalog[i];
    const row = index.rows[i];
    const vec = vectors?.get(entry.code)?.vector;
    const valid = !!vec && !!core && vec.length === core.length;
    if (vec && core && !valid) incompatible = true;
    let keyword = 0, full = 0;
    if (valid && feature && feature !== core && feature.length === vec.length) {
      // 4096 维字典超过 1 GiB，同一遍读取同时计算两个相似度。
      for (let j = 0; j < vec.length; j++) {
        const n = vec[j];
        keyword += n * core[j];
        full += n * feature[j];
      }
    } else if (valid) {
      keyword = cosine(core, vec);
      full = keyword;
    }
    const combined = combination && valid ? cosine(combination, vec) : 0;
    const semantic = Math.max(full, keyword, combined);
    const vote = nearby?.support.get(entry.code);
    let direct = false, parents = 0, matched = 0, titleKey = "";
    for (const u of units) {
      if (row.title.includes(u.key)) { matched += u.weight; titleKey += u.key; }
      else if (row.ancestor.includes(u.key)) { if (u.meaningful) parents++; continue; }
      else if (row.details.includes(u.key)) matched += u.weight * .6;
      else continue;
      if (u.meaningful) direct = true;
    }
    // 单独的父级命中不能扩散到整支分类。允许高相似度或多篇独立文献召回新词。
    const independent = semantic >= .55 && keyword >= .35 && row.meaningful;
    const supported = !!vote && vote.count >= 2 && vote.score >= .08;
    if (!direct && !independent && !supported && !(valid && semantic >= .45 && methods.length)) continue;
    // 背景中若干相邻二字词常来自同一术语，不能当作多份独立证据。
    const contextual = context.some(key => row.ancestor.includes(key) || row.title.includes(key));
    const objectMatch = objects.some(name => entry.ancestors?.includes(name) || row.literal.includes(name));
    const methodMatch = methods.some(name => row.literal.includes(name));
    if (!direct && !independent && !supported && !(objectMatch && methodMatch)) continue;
    const hierarchy = parents > 0 || contextual || objectMatch;
    if (direct && hierarchy && titleKey) {
      qualified.add(titleKey);
      if (parents) subjects.add(entry.code.slice(0, 4));
    }
    const exact = phrases.some(word => row.literal.includes(word));
    const lexical = clamp(matched / total + (exact ? .3 : 0));
    const domain = clamp((parents ? .55 : 0) + (contextual ? .25 : 0) + (objectMatch ? .75 : 0) + (exact ? .25 : 0));
    const featureScore = semanticScore(combination ? .7 * full + .3 * combined : full);
    matches.push({ entry, direct, hierarchy, titleKey, supported, objectMatch, methodMatch, lexical, domain, featureScore,
      vote: vote?.score || 0, coreScore: semanticScore(keyword), similarity: valid ? semantic : undefined });
  }

  const reliability = nearby?.support.size ? Math.min(1, nearby.size / 10) : 0;
  const hasObject = matches.some(m => m.objectMatch && (m.direct || m.methodMatch || (m.similarity || 0) >= .62));
  // 从筛选前的候选重新排序，调参也保留父子类约束，不能只重排已展示的五项。
  function order(weights: RecommendationWeights["ipc"]) {
    const neighborWeight = weights.neighbors * reliability;
    const scored = matches.map(item => {
      const valid = item.similarity !== undefined;
      const base = (weights.lexical * item.lexical + weights.domain * item.domain + neighborWeight * item.vote
        + (valid ? weights.feature * item.featureScore + weights.core * item.coreScore : 0))
        / (weights.lexical + weights.domain + neighborWeight + (valid ? weights.feature + weights.core : 0));
      // “防尘”等目的可以跨行业。优先同时命中对象和手段的分支，独立文献支持的其他方向仍可保留。
      const penalty = valid && hasObject && !item.objectMatch && !item.supported ? .82 : 1;
      const score = clamp(base * penalty + (item.methodMatch && item.objectMatch ? .12 : 0));
      return { ...item, score };
    });
    // 有具体且同时符合上级语境的小组时，避免宽泛小类只凭向量分压过该小组。
    const childScores = new Map<string, number>();
    for (const item of scored) {
      if (!item.direct || !item.hierarchy || item.entry.code.length <= 4) continue;
      const parent = item.entry.code.slice(0, 4);
      childScores.set(parent, Math.max(childScores.get(parent) || 0, item.score));
    }
    for (const item of scored) {
      const child = childScores.get(item.entry.code);
      if (child) item.score = Math.min(item.score, child - .001);
    }
    const ordered = scored.filter(({ entry, direct, hierarchy, titleKey, supported, similarity }) => {
      if (supported || hierarchy) return true;
      if (direct) return !qualified.has(titleKey) || (similarity || 0) >= .55;
      // 仅在已确认具体上级语境时抑制跨领域孤立命中，同领域语义候选继续参与排序。
      return !subjects.size || subjects.has(entry.code.slice(0, 4)) || !!(input.background && (similarity || 0) >= .65);
    }).sort((a,b) => b.score - a.score || a.entry.code.localeCompare(b.entry.code));
    const pool = ordered.filter(item => item.similarity === undefined || item.direct || item.supported ||
      item.objectMatch || item.score >= Math.max(.2, ordered[0].score * .6)).slice(0, 40);
    // 无上下文时保留原始顺序。有进一步的技术描述、且前五全是同一大组时，
    // 最多留两个位置给有独立证据、分数接近的其他方向。保留前三名和同组的强证据。
    const group = (item: Match) => item.entry.code.split("/")[0];
    if (context.length && pool.length > 5 && pool.slice(0,5).every(item => group(item) === group(pool[0]))) {
      const seen = new Set([group(pool[0])]);
      for (let pos = 3; pos < 5; pos++) {
        if (pool[pos].supported || pool[pos].methodMatch && pool[pos].objectMatch) continue;
        const next = pool.findIndex((item, i) => i > pos && !seen.has(group(item)) &&
          item.score >= pool[pos].score - .07 && (item.objectMatch || item.supported || item.hierarchy && item.direct));
        if (next === -1) break;
        const [alternative] = pool.splice(next,1);
        pool.splice(pos,0,alternative);
        seen.add(group(alternative));
      }
    }
    return pool.slice(0, 10);
  }
  input.capture?.(weights => order(weights).map(item => item.entry.code));
  const items = order(currentWeights().ipc).map(({ entry, score, lexical, similarity, objectMatch, methodMatch }) => {
    const code = entry.code;
    const parents = [code.slice(0, 4), code.replace(/\/\d+$/, "/00")].filter(parent => parent !== code && index.codes.has(parent));
    const evidence: IpcEvidence = { code, score: round(score), lexical: round(lexical),
      semanticSample: nearby?.semanticSample, objectMatch, methodMatch,
      similarity: similarity === undefined ? undefined : round(similarity), parents,
      support: nearby ? nearby.support.get(code)?.count || 0 : undefined, sample: nearby?.size, families: nearby?.families };
    return { entry, evidence };
  });
  return { items, incompatible };
}
