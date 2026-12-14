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

export async function searchPatentVectors(
  params: PatentSearchParams,
  config: PatentSearchConfig,
  request: SearchRequest,
  embed: (text: string) => Promise<number[]>,
  cache = readinessCache,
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
  const response = await request(
    `${readiness.indices.map(encodeURIComponent).join(",")}/_search`,
    {
      size: config.vectorTopK,
      _source: ["patent_id", "content_version"],
      track_total_hits: false,
      query: {
        knn: {
          [config.vectorField]: {
            vector,
            k: config.vectorTopK,
            filter: {
              bool: {
                filter: [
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
  const hits =
    (
      response.hits as {
        hits?: Array<{
          _source?: { patent_id?: string; content_version?: string };
        }>;
      }
    )?.hits || [];
  const valid = hits.filter(
    (hit) => hit._source?.patent_id && hit._source.content_version,
  );
  return {
    status: "ready",
    ids: [...new Set(valid.map((hit) => hit._source!.patent_id!))],
    versions: Object.fromEntries(
      valid.map((hit) => [
        hit._source!.patent_id!,
        hit._source!.content_version!,
      ]),
    ),
  };
}
