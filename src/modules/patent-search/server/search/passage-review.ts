import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { getPatentComparisonMaterials } from "@/modules/patents/server/repository";
import type { Passage, Review } from "../../contracts/exploration";
import type { PatentFormulaNode } from "../../domain/formula";
import type { Json, SearchRequest } from "./client";
import { patentPlainText } from "./indexing";

type Section = "claim" | "description" | "background";
type Matcher = (text: string, section: Section) => { terms: string[]; complete: boolean };
const normalize = (value: string) => value.replace(/\s+/g, "").toLowerCase();

// 专利库 JSONB 标量通过 ::text 读取时，首尾带双引号，内部换行仍是转义字符。
function bodyText(raw: string) {
  const text = raw.trim();
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return patentPlainText(JSON.parse(text)); } catch { /* 普通引号包围的原文 */ }
  }
  return patentPlainText(text);
}

// 正文复核只定位正向技术用词。分类、著录字段和 NOT 由原检索查询执行，不生成正文证据。
function expression(node: PatentFormulaNode): Matcher | undefined {
  if (node.type === "not") return;
  if (node.type === "term") {
    if (!["FULL", "CL", "DESC"].includes(node.field)) return;
    const word = normalize(node.value);
    return (text, section) => {
      const complete = !!word && (node.field === "FULL" || (node.field === "CL") === (section === "claim")) && text.includes(word);
      return { terms: complete ? [node.value] : [], complete };
    };
  }
  const left = expression(node.left), right = expression(node.right);
  if (!left || !right) return left ?? right;
  return (text, section) => {
    const a = left(text, section), b = right(text, section);
    if (node.type === "or" && a.complete !== b.complete) return a.complete ? a : b;
    return { terms: [...a.terms, ...b.terms], complete: node.type === "and" ? a.complete && b.complete : a.complete || b.complete };
  };
}

const generic = new Set("利用 应用 采用 设置 进行 用于 通过 实现 一种 以及 具有 包括 使得 设备 装置 工作 结构 内部 之间 可以 相关 根据 位置 方案".split(" "));
export function passageMatcher(node: PatentFormulaNode | null, semanticText: string): Matcher | undefined {
  if (node) return expression(node);
  const words = new Set<string>();
  for (const part of new Intl.Segmenter("zh", { granularity: "word" }).segment(semanticText.slice(0, 4000))) {
    if (part.isWordLike && part.segment.length >= 2 && !generic.has(part.segment)) words.add(normalize(part.segment));
    if (words.size === 32) break;
  }
  if (!words.size) return;
  return text => {
    const terms = [...words].filter(word => text.includes(word));
    return { terms, complete: terms.length >= Math.max(2, Math.ceil(words.size * 0.5)) };
  };
}

export function locatePassage(match: Matcher, claims: string, description: string): Passage | undefined {
  let score = 0, best: Passage | undefined;
  function inspect(section: Section, location: string, block: string, parent = "") {
    const current = normalize(block);
    const { terms, complete } = match(current + (parent ? "\n" + parent : ""), section);
    const distinct = [...new Set(terms)];
    const local = distinct.find(word => current.includes(normalize(word)));
    if (!local) return;
    // 跨段散落的词不拼成一条证据。仅同段或明确引用的上位权利要求可共同支持。
    const strength = complete && distinct.length >= 2;
    const weight = (strength ? 30 : 0) + (section === "claim" ? 6 : section === "description" ? 3 : 0)
      + Math.min(distinct.length, 10);
    if (weight <= score) return;
    score = weight;
    const lower = block.toLowerCase();
    const positions = distinct.map(word => lower.indexOf(word.toLowerCase())).filter(i => i >= 0).sort((a, b) => a - b);
    let start = 0, coverage = 0;
    for (const position of positions) {
      const count = positions.filter(p => p >= position && p < position + 135).length;
      if (count > coverage) {
        start = Math.max(0, position - 30);
        coverage = count;
      }
    }
    best = { section: strength ? section : "partial", location: location.slice(0, 80),
      terms: distinct.slice(0, 10).map(word => word.slice(0, 80)),
      excerpt: (start ? "…" : "") + block.slice(start, start + 180) + (block.length > start + 180 ? "…" : "") };
  }
  const parents = new Map<string, string>();
  const blocks = bodyText(claims).slice(0, 80000).split(/\n\s*(?=\d{1,4}\s*[.．、](?!\d))/);
  for (const block of blocks.slice(0, 120)) {
    const num = block.match(/^\s*(\d{1,4})\s*[.．、]/)?.[1];
    const ref = block.slice(0, 90).match(/权利要求\s*(\d{1,4})\s*所述/)?.[1];
    const parent = ref ? parents.get(ref) : undefined;
    const text = block.replace(/\s+/g, " ").trim();
    const label = "权利要求" + (num ? " " + num : "");
    inspect("claim", label, text);
    if (parent) inspect("claim", label + "（含引用项 " + ref + "）", text, parent);
    if (num) parents.set(num, (normalize(text) + "\n" + (parent ?? "")).slice(0, 16000));
  }
  let background = false;
  const backgroundLines: string[] = [];
  for (const line of bodyText(description).slice(0, 160000).split(/\n+/).slice(0, 800)) {
    const block = line.trim().replace(/^\[\d+\]\s*/, "");
    if (/^背\s*景\s*技\s*术/.test(block)) background = true;
    if (/^(?:发明内容|实用新型内容|技术方案|附图说明|具体实施|实施例)/.test(block)) background = false;
    if (background) backgroundLines.push(block);
    // 对无换行的长段落采用有限重叠窗口，避免跨整篇说明书拼接用词。
    for (let i = 0; i < block.length; i += 500) {
      inspect(background ? "background" : "description", background ? "背景技术" : "说明书段落", block.slice(i, i + 620));
    }
  }
  // 背景中跨段提及的组合仍是线索，不能因全文命中而当作本案方案加分。
  if (backgroundLines.length > 1 && (!best || best.section === "partial")) {
    inspect("background", "背景技术（跨段提及）", backgroundLines.join(" "));
  }
  return best;
}

export async function reviewCandidates(request: SearchRequest, index: string, query: Json,
  match: Matcher, limit: number, timeoutMs: number): Promise<Review> {
  const review: Review = { checked: 0, passages: [] };
  try {
    const result = await request(index + "/_search", {
      size: limit, query, track_total_hits: false, _source: ["patent_id", "content_version"],
      sort: [{ _score: "desc" }, { patent_id: "asc" }],
    });
    const hits = (result.hits as { hits: { _source: { patent_id: string; content_version: string } }[] }).hits;
    if (!hits.length) return review;
    const versions = new Map(hits.map(({ _source: row }) => [row.patent_id, row.content_version]));
    const ids = [...versions.keys()].filter(id => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id));
    const rows = await getPatentComparisonMaterials(ids, Math.min(4000, timeoutMs), ["claims", "description"], true);
    for (const [id, row] of rows) {
      assertOperationActive();
      const version = versions.get(id);
      if (!version || row.contentVersion !== version || !row.availableSections.length) continue;
      const passage = locatePassage(match, row.claims, row.description);
      if (passage) review.passages.push({ id, version, ...passage });
      review.checked++;
    }
    if (review.checked < hits.length) review.unavailable = true;
  } catch {
    assertOperationActive();
    review.unavailable = true;
  }
  return review;
}

// 只重排已有候选。用版本号绑定证据，旧文献更新后不会沿用先前的段落加分。
export function reviewedQuery(query: Json, review?: Review, semanticOnly = false): Json {
  // 自然语言的分词只提供弱正向信号。背景提及常是同类技术的表述，不能据此否定语义相关性。
  const weights = semanticOnly
    ? { claim: 1.15, description: 1.08, background: 1, partial: 1 }
    : { claim: 2.2, description: 1.5, background: 0.25, partial: 1 };
  const active = review?.passages.filter(item => weights[item.section] !== 1);
  if (!active?.length) return query;
  const weightsById = Object.fromEntries(active.map(item => [item.id, [item.version, weights[item.section]]]));
  return { function_score: {
    query, boost_mode: "multiply", script_score: { script: {
      source: "def w = params.weights[doc['patent_id'].value]; return w != null && doc['content_version'].size() > 0 && doc['content_version'].value.toString().equals(w[0]) ? w[1] : 1.0",
      params: { weights: weightsById },
    } },
  } };
}
