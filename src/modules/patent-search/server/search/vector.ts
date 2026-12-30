import type { PatentSearchConfig } from "./config";
import { isMissingIndex, type Json, type SearchRequest } from "./client";
import type { PatentSearchParams } from "../../contracts/search";
import { filtersFor } from "../../domain/query";

export type VectorStatus =
  | "ready"
  | "missing_index"
  | "missing_field"
  | "empty"
  | "disabled"
  | "skipped"
  | "error";
export interface VectorResult {
  status: VectorStatus;
  ids: string[];
  versions?: Record<string, string>;
  scores?: Record<string, number>;
  truncated?: boolean;
}
interface Readiness {
  status: "ready" | "missing_index" | "missing_field" | "empty";
  indices: string[];
  dimension?: number;
}

export class VectorReadinessCache {
  private entries = new Map<
    string,
    { expires: number; value: Promise<Readiness> }
  >();
  async get(key: string, ttl: number, read: () => Promise<Readiness>) {
    const cached = this.entries.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    if (this.entries.size > 20) this.entries.clear();
    const value = read();
    this.entries.set(key, { expires: Date.now() + ttl, value });
    try {
      return await value;
    } catch (error) {
      this.entries.delete(key);
      throw error;
    }
  }
}
const readinessCache = new VectorReadinessCache();

// 低峰值时按超过绝对下限的余量收窄窗口。纯语义没有全文兜底，保留更宽的分差。
export function semanticFloor(best: number, config: PatentSearchConfig, hybrid = false) {
  const minimum = config.semanticMinScore ?? 0.65;
  const gap = Math.min(config.semanticScoreGap ?? 0.12, hybrid ? config.hybridScoreGap ?? 0.06 : Infinity);
  const headroom = Math.max(0, best - minimum);
  return Math.max(minimum, best - Math.min(gap, headroom * (hybrid ? 0.5 : 0.8)));
}

export async function searchPatentVectors(
  params: PatentSearchParams,
  config: PatentSearchConfig,
  request: SearchRequest,
  embed: (text: string) => Promise<number[]>,
  cache = readinessCache,
  adaptive?: { scope?: Json; budget?: number; hybrid?: boolean },
): Promise<VectorResult> {
  if (!config.vectorEnabled) return { status: "disabled", ids: [] };
  // 布尔检索式严格执行原式；不将 NOT、字段运算符交给语义模型。
  const text = (params.keywords || []).join(" ").trim();
  if (params.docNumber || params.formula || !text)
    return { status: "skipped", ids: [] };
  const key = JSON.stringify([
    config.url,
    config.username,
    config.apiKey,
    config.semanticIndex,
    config.vectorField,
    config.embeddingVersion,
  ]);
  const readiness = await cache.get(key, config.readinessTtlMs, async () => {
    let mapping: Json;
    try {
      mapping = await request(`${config.semanticIndex}/_mapping`);
    } catch (error) {
      if (isMissingIndex(error))
        return { status: "missing_index", indices: [] };
      throw error;
    }
    const indices: string[] = [];
    let dimension: number | undefined;
    for (const [index, raw] of Object.entries(mapping)) {
      const field = (
        raw as {
          mappings?: {
            properties?: Record<string, { type?: string; dimension?: number }>;
          };
        }
      ).mappings?.properties?.[config.vectorField];
      if (!field) continue;
      if (field.type !== "knn_vector" || !field.dimension)
        throw new Error("向量字段类型或维度无效");
      if (dimension && dimension !== field.dimension)
        throw new Error("向量索引别名指向不同维度的索引");
      dimension = field.dimension;
      indices.push(index);
    }
    if (!indices.length) return { status: "missing_field", indices: [] };
    const response = await request(
      `${indices.map(encodeURIComponent).join(",")}/_search`,
      {
        size: 1,
        _source: false,
        track_total_hits: false,
        query: {
          bool: {
            filter: [
              { exists: { field: config.vectorField } },
              { term: { embedding_model_version: config.embeddingVersion } },
            ],
          },
        },
      },
    );
    const hits = (response.hits as { hits?: unknown[] })?.hits;
    return { status: hits?.length ? "ready" : "empty", indices, dimension };
  });
  if (readiness.status !== "ready")
    return { status: readiness.status, ids: [] };
  const vector = await embed(text);
  if (vector.length !== readiness.dimension)
    throw new Error("查询向量与索引维度不一致");
  if (!vector.every((value) => Number.isFinite(value)))
    throw new Error("查询向量包含无效数值");
  const budget = adaptive?.budget ?? config.semanticBudget ?? 2048;
  let size = adaptive ? Math.min(64, budget) : config.vectorTopK;
  const fetchWindow = async (size: number) => {
    const response = await request(
      `${readiness.indices.map(encodeURIComponent).join(",")}/_search`,
      {
        size,
        _source: ["patent_id", "content_version"],
        track_total_hits: false,
        query: {
          knn: {
            [config.vectorField]: {
              vector,
              k: size,
              filter: {
                bool: {
                  filter: [
                    ...(adaptive?.scope ? [adaptive.scope] : []),
                    // 既有向量索引未保存申请日；该条件在文本索引候选回查时统一校验。
                    // 不直接向旧向量索引添加 app_date 范围，否则有效向量会全部被排除。
                    ...filtersFor({
                      ...params,
                      appDateFrom: undefined,
                      appDateTo: undefined,
                      // 向量索引没有标题摘要，排除词由文本索引候选回查统一执行。
                      excludedKeywords: undefined,
                    }),
                    {
                      term: { embedding_model_version: config.embeddingVersion },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    );
    return (
      response.hits as {
        hits?: Array<{
          _score?: number;
          _source?: { patent_id?: string; content_version?: string };
        }>;
      }
    )?.hits || [];
  };
  let hits = await fetchWindow(size);
  let truncated = false;
  if (adaptive) {
    // 索引原始分数并非概率。只有窗口末尾仍相关时才扩大范围，查询向量始终复用。
    for (;;) {
      const best = hits[0]?._score ?? 0;
      const floor = semanticFloor(best, config, adaptive.hybrid);
      const accepted = hits.filter(hit => Number.isFinite(hit._score) && hit._score! >= floor);
      const more = hits.length === size && accepted.length === hits.length;
      if (!more || size >= budget) {
        hits = accepted;
        truncated = more;
        break;
      }
      size = Math.min(budget, size * 2);
      try { hits = await fetchWindow(size); }
      catch (error) {
        if (!accepted.length) throw error;
        hits = accepted;
        truncated = true;
        break;
      }
    }
  }
  const valid = hits.filter(
    (hit) => hit._source?.patent_id && hit._source.content_version,
  );
  return {
    status: "ready",
    ...(truncated ? { truncated } : {}),
    ids: [...new Set(valid.map((hit) => hit._source!.patent_id!))],
    scores: Object.fromEntries(valid.filter(hit => Number.isFinite(hit._score))
      .map(hit => [hit._source!.patent_id!, hit._score!])),
    versions: Object.fromEntries(
      valid.map((hit) => [
        hit._source!.patent_id!,
        hit._source!.content_version!,
      ]),
    ),
  };
}
