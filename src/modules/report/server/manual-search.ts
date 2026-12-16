import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { searchPatents, searchPatentsPostgres } from "@/modules/patent-search/server/services/patent-search/service";
import { OpenSearchNotConfiguredError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import type { ReportWorkflowContext } from "../contracts";

export async function searchManualConditions(strategy: SearchStrategy) {
  const params = { ...strategy, searchScope: "all" as const, browseAll: true, limit: 50, traceFormulaGroups: true };
  try {
    return await searchPatents(params);
  } catch (error) {
    assertOperationActive();
    if (!(error instanceof OpenSearchNotConfiguredError || error instanceof OpenSearchUnavailableError)) throw error;
    return searchPatentsPostgres(params, error instanceof OpenSearchNotConfiguredError ? "not_configured" : "unavailable");
  }
}

export async function retrieveManualPatents(state: ReportWorkflowContext, strategy: SearchStrategy): Promise<ReportWorkflowContext> {
  const result = await searchManualConditions(strategy);
  const items = result.items.map(patent => ({
    ...patent,
    retrievalRouteIds: patent.retrievalRouteIds?.length ? patent.retrievalRouteIds
      : patent.matchSources?.length ? patent.matchSources.map(source => `manual:${source}`) : ["manual"],
  }));
  return {
    ...state,
    searchResult: { total: result.total, limit: result.limit, offset: 0, items },
    retrievalRounds: [{ routeId: "manual", label: "按指定条件检索", status: "completed", total: result.total, returned: items.length }],
    retrievalWarnings: [...(result.degradationNotice ? [result.degradationNotice] : []), ...(result.retrieval?.warnings || [])].slice(0, 20),
    candidateScreening: items.map(({ id }) => ({ id, proceed: true, reason: "符合检索条件，供选择比对", matchedFeatureIds: [] })),
  };
}
