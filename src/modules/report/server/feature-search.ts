import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import type { ReportWorkflowContext } from "../contracts";
import { retrieveSemanticFeature } from "./semantic-feature-retriever";
import { retrieveKeywordFeature } from "./keyword-feature-retriever";
import { getReportFeatureRetrievalMode } from "./feature-retrieval-mode";
import { OpenSearchError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { preclassifyRetrievalCandidates, rankReportCandidatesByRetrieval } from "../domain/retrieval-preclassification";
import { hasScopedKeywords, reportFeatureFormula, reportIpcCodes } from "../domain/report-keyword-formula";

function retrievalFailure(error: unknown, channel: string) {
  recordProcessError(`report.${channel}_retrieval`, error);
  console.warn("Report OpenSearch channel failed", {
    channel, status: error instanceof OpenSearchError ? error.status : undefined,
    type: error instanceof OpenSearchUnavailableError ? "connection_or_timeout" : error instanceof OpenSearchError && /^[a-z_]{1,80}$/.test(error.errorType) ? error.errorType : "execution_error",
  });
  if (error instanceof OpenSearchUnavailableError)
    return /timeout|超时/i.test(error.message) ? "OpenSearch 查询超时，请检查服务负载及数据盘连接。" : "OpenSearch 连接不可用，请检查容器是否正常运行、数据盘是否已连接以及 OPENSEARCH_URL。";
  if (error instanceof OpenSearchError) {
    if (error.status === 401 || error.status === 403) return "OpenSearch 认证或权限不足，请检查服务凭据和索引读取权限。";
    if (error.status === 404 && error.errorType === "index_not_found_exception") return `OpenSearch 索引不存在，请核对数据盘及 ${channel === "semantic" ? "OPENSEARCH_SEMANTIC_INDEX" : "OPENSEARCH_TEXT_INDEX"}。`;
    return `OpenSearch 查询被拒绝（HTTP ${error.status}），请检查索引字段、查询配置及服务日志。`;
  }
  return "请检查 OpenSearch 索引、连接及服务日志。";
}

async function mapLimited<T, R>(items: T[], action: (item: T) => Promise<R>) {
  const result: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, items.length) }, async () => {
    while (next < items.length) { const index = next++; assertOperationActive(); result[index] = await action(items[index]); }
  }));
  return result;
}

type Patent = NonNullable<ReportWorkflowContext["searchResult"]>["items"][number];

export async function retrieveReportFeatures(state: ReportWorkflowContext, dependencies: {
  mode?: "keyword" | "hybrid";
  keyword?: typeof retrieveKeywordFeature;
  semantic?: typeof retrieveSemanticFeature;
} = {}): Promise<ReportWorkflowContext> {
  const mode = dependencies.mode || getReportFeatureRetrievalMode();
  const routes = state.retrievalPlan!.routes;
  const results = await mapLimited(routes, async original => {
    const method = original.searchMode === "ipc" ? "IPC 分类检索" : hasScopedKeywords(original) ? "指定字段关键词检索" : "全文关键词检索";
    const route = { ...original, id: `${original.id}:keyword`, label: `${original.featureId} ${method}` };
    try { return { route, ...await (dependencies.keyword || retrieveKeywordFeature)(original, 20) }; }
    catch (error) { assertOperationActive(); return { route, items: [], status: "error", reason: `${route.featureId} 关键词检索失败：${retrievalFailure(error, "keyword")}` }; }
  });
  // 首轮全文AND检索完成后才进行向量补充；两轮各最多并发两项。
  const semanticResults = mode === "hybrid" ? await mapLimited(routes.filter(route => route.searchMode !== "ipc"), async original => {
    const route = { ...original, id: `${original.id}:semantic`, label: `${original.featureId} 向量补充召回` };
    try {
      const requiredFormula = hasScopedKeywords(route) ? reportFeatureFormula(route) : undefined;
      const codes = requiredFormula && route.formulaMode === "manual" ? [] : reportIpcCodes(route);
      return { route, ...await (dependencies.semantic || retrieveSemanticFeature)(route.semanticQuery!, codes, 20, { requiredFormula }) };
    }
    catch (error) { assertOperationActive(); return { route, items: [], status: "error", reason: `${route.featureId} 向量补充失败：${retrievalFailure(error, "semantic")}首轮检索结果已保留。` }; }
  }) : [];
  const allResults = [...results, ...semanticResults];
  const merged = new Map<string, Patent & { fusion: number }>();
  const publicationToId = new Map<string, string>();
  for (const result of allResults) {
    const seen = new Set<string>();
    result.items.forEach((patent, index) => {
      const publication = patent.docNumber.replace(/\s/g, "").toUpperCase();
      const id = publicationToId.get(publication) || patent.id;
      if (publication) publicationToId.set(publication, id);
      if (seen.has(id)) return;
      seen.add(id);
      const old = merged.get(id);
      merged.set(id, { ...patent, id, source: "database", retrievalRouteIds: [...new Set([...(old?.retrievalRouteIds || []), result.route.id])], fusion: (old?.fusion || 0) + 1 / (60 + index + 1) });
    });
  }
  const recalled: ReportWorkflowContext = { ...state, retrievalPlan: { ...state.retrievalPlan!, retrievalMethod: mode, relevanceMethod: "retrieval-feature-count" },
    candidateScreening: undefined,
    retrievalWarnings: allResults.flatMap(result => result.reason ? [result.reason] : []).slice(0, 20),
    retrievalRounds: allResults.map(result => ({ routeId: result.route.id, label: result.route.label,
      status: result.status === "ready" ? "completed" : result.status === "error" ? "failed" : result.route.id.endsWith(":semantic") ? "pending_vector_index" : "failed",
      total: result.items.length, returned: result.items.length, ...(result.reason ? { reason: result.reason } : {}),
    })), retrievalCandidateCount: merged.size,
    searchResult: { total: merged.size, limit: 50, offset: 0, items: [] },
  };
  const candidates = [...merged.values()].map(({ fusion, ...patent }) => ({ ...patent, relevanceScore: fusion }));
  const { items, preliminary } = preclassifyRetrievalCandidates(recalled, candidates, 50);
  return { ...recalled, preliminaryClassification: preliminary, searchResult: { ...recalled.searchResult!, items } };
}

/** 程序按检索来源计数、排序和初判，不再调用标题摘要相关性模型。 */
export async function rankReportFeatureCandidates(state: ReportWorkflowContext): Promise<ReportWorkflowContext> {
  return rankReportCandidatesByRetrieval(state);
}
