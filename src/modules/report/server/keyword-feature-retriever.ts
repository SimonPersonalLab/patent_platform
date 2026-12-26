import { getPatentSearchConfig, type PatentSearchConfig } from "@/modules/patent-search/server/search/config";
import { createSearchRequest, type SearchRequest } from "@/modules/patent-search/server/search/client";
import { searchOpenSearchPatents, toPatent } from "@/modules/patent-search/server/search/search";
import { filtersFor, lexicalQuery, sourceFields } from "@/modules/patent-search/domain/query";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { operationSignal } from "@/infrastructure/operations/cancellation";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { hasScopedKeywords, reportFeatureFormula, reportFormulaQuery, reportIpcCodes, reportKeywordGroups } from "../domain/report-keyword-formula";

function keywordFeatureQuery(route: RetrievalPlan["routes"][number]) {
  const custom = route.searchModes && (route.searchModes.length > 1 || route.groupConnector === "OR" || route.inactiveKeywords?.length);
  if (custom || route.searchMode === "ipc" || hasScopedKeywords(route)) return reportFormulaQuery(reportFeatureFormula(route));
  const params = { keywords: route.keywords, keywordMatch: "all" as const, keywordGroups: normalizeKeywordGroups(route.keywords, reportKeywordGroups(route)), ipcCodes: reportIpcCodes(route), searchScope: "all" as const };
  return route.formulaMode === "manual" ? reportFormulaQuery(route.formula || "") : { bool: { must: [lexicalQuery(params)], filter: filtersFor(params) } };
}

export async function searchKeywordFeaturePage(
  plan: RetrievalPlan,
  cursor?: string,
  dependencies: { config?: PatentSearchConfig; request?: SearchRequest; routeIds?: readonly string[] } = {},
) {
  const selection = dependencies.routeIds && new Set(dependencies.routeIds);
  const routeNames = new Map<string, string>();
  const should = plan.routes.flatMap((route, index) => {
    if (selection && !selection.has(route.id)) return [];
    // 使用完整计划的索引命名，避免用户提供的 ID 和内部查询名称冲突。
    const name = `feature-route:${index}`;
    routeNames.set(name, route.id);
    return [{ bool: { must: [keywordFeatureQuery(route)], _name: name } }];
  });
  if (!should.length || (selection && selection.size !== should.length))
    throw new Error("请从当前检索计划中选择有效的检索路线。");
  const config = dependencies.config || getPatentSearchConfig();
  if (!config) throw new Error("未配置 OpenSearch，无法执行逐特征检索。");
  const parent = operationSignal();
  const signal = AbortSignal.any([AbortSignal.timeout(config.timeoutMs), ...(parent ? [parent] : [])]);
  // 在同一查询内对各特征取并集；同一专利只返回一次，多个命中的分数共同参与排序。
  return searchOpenSearchPatents({ browseAll: true, sortBy: "relevance", limit: 20, cursor }, config, {
    request: dependencies.request || createSearchRequest(config, signal),
    routeNames,
    lexicalQueryOverride: { bool: { should, minimum_should_match: 1 } },
  });
}

/** 直接查文本索引，不检查向量索引，也不调用 Embedding。 */
export async function retrieveKeywordFeature(route: RetrievalPlan["routes"][number], limit = 20, dependencies: { config?: PatentSearchConfig | null; request?: SearchRequest } = {}) {
  const config = dependencies.config === undefined ? getPatentSearchConfig() : dependencies.config;
  if (!config) return { items: [], status: "unavailable", reason: "未配置 OpenSearch，无法执行技术特征关键词检索。" };
  if (route.searchMode !== "ipc" && !route.keywords.length) return { items: [], status: "unavailable", reason: "该技术特征缺少关键词，关键词检索未执行。" };
  const parent = operationSignal();
  const signal = AbortSignal.any([AbortSignal.timeout(config.timeoutMs), ...(parent ? [parent] : [])]);
  const request = dependencies.request || createSearchRequest(config, signal);
  const result = await request(`${config.textIndex}/_search`, {
    size: limit, _source: sourceFields, track_total_hits: false,
    query: keywordFeatureQuery(route),
    sort: [{ _score: "desc" }, { patent_id: "asc" }],
  });
  const hits = (result.hits as { hits?: Array<{ _source: Record<string, unknown> }> })?.hits || [];
  return { items: hits.map(hit => toPatent(hit, ["keyword"])), status: "ready" };
}
