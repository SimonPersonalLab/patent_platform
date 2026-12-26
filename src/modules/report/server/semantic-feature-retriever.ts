import { getPatentSearchConfig, type PatentSearchConfig } from "@/modules/patent-search/server/search/config";
import { createSearchRequest, embedPatentQuery, type SearchRequest } from "@/modules/patent-search/server/search/client";
import { searchPatentVectors, type VectorReadinessCache } from "@/modules/patent-search/server/search/vector";
import { toPatent } from "@/modules/patent-search/server/search/search";
import { sourceFields, filtersFor } from "@/modules/patent-search/domain/query";
import type { PatentSearchResult } from "@/modules/patent-search/contracts/search";
import { operationSignal } from "@/infrastructure/operations/cancellation";
import { reportFormulaQuery } from "../domain/report-keyword-formula";

/** 报告专用纯语义通道，不以布尔词面匹配代替向量召回。 */
export async function retrieveSemanticFeature(query: string, ipcCodes: string[], limit = 20, dependencies: {
  config?: PatentSearchConfig | null; request?: SearchRequest; embed?: (text: string) => Promise<number[]>; cache?: VectorReadinessCache;
  requiredFormula?: string;
} = {}): Promise<{ items: PatentSearchResult[]; status: string; reason?: string }> {
  const config = dependencies.config === undefined ? getPatentSearchConfig() : dependencies.config;
  if (!config) return { items: [], status: "unavailable", reason: "未配置 OpenSearch，无法执行技术特征语义检索。" };
  const parent = operationSignal();
  const signal = AbortSignal.any([AbortSignal.timeout(config.timeoutMs), ...(parent ? [parent] : [])]);
  const request = dependencies.request || createSearchRequest(config, signal);
  const params = { keywords: [query], ipcCodes };
  const vector = await searchPatentVectors(params, config, request,
    dependencies.embed || (text => embedPatentQuery(text, config, signal)), dependencies.cache);
  if (vector.status !== "ready") return { items: [], status: vector.status, reason: `向量检索未就绪（${vector.status}），请检查向量索引、字段、模型版本及启用配置。` };
  if (!vector.ids.length) return { items: [], status: "ready" };
  // 回查当前文献并校验版本，不接受孤立、过期向量或已不满足 IPC 的结果。
  const filter = filtersFor(params);
  // 语义索引没有权利要求和说明书。回查同一版本的文本时执行用户限定的完整布尔式。
  if (dependencies.requiredFormula) filter.push(reportFormulaQuery(dependencies.requiredFormula));
  const response = await request(`${config.textIndex}/_search`, {
    size: vector.ids.length, _source: [...sourceFields, "content_version"],
    query: { bool: { filter: [...filter, { terms: { patent_id: vector.ids } }] } },
  });
  const hits = (response.hits as { hits?: Array<{ _source: Record<string, unknown> }> })?.hits || [];
  const byId = new Map(hits.map(hit => [String(hit._source.patent_id), hit]));
  return { status: "ready", items: vector.ids.flatMap(id => {
    const hit = byId.get(id);
    return hit && String(hit._source.content_version || "") === vector.versions?.[id] ? [toPatent(hit, ["semantic"])] : [];
  }).slice(0, limit) };
}
