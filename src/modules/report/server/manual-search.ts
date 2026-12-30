import { sharedSearch } from "@/modules/patent-search/domain/search-units";
import { explorePatents } from "@/modules/patent-search/server/search/exploration";
import { scopeCodes, searchModes } from "@/modules/patent-search/contracts/exploration";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { searchPatents, searchPatentsPostgres } from "@/modules/patent-search/server/services/patent-search/service";
import { OpenSearchNotConfiguredError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import type { ReportWorkflowContext } from "../contracts";

export async function searchManualConditions(strategy: SearchStrategy) {
  const ipcCodes = strategy.exploration?.ipcPolicy === "strict" ? scopeCodes(strategy.exploration.ipc) : strategy.ipcCodes;
  const params = { ...strategy, ipcCodes, searchScope: "all" as const, browseAll: true, limit: 50, traceFormulaGroups: true };
  try {
    return await searchPatents(params);
  } catch (error) {
    assertOperationActive();
    if (!(error instanceof OpenSearchNotConfiguredError || error instanceof OpenSearchUnavailableError)) throw error;
    return searchPatentsPostgres(params, error instanceof OpenSearchNotConfiguredError ? "not_configured" : "unavailable");
  }
}

export async function retrieveManualPatents(state: ReportWorkflowContext, strategy: SearchStrategy): Promise<ReportWorkflowContext> {
  strategy = sharedSearch(strategy);
  state = { ...state, manualSearch: strategy };
  const options = strategy.exploration;
  if (options && !strategy.docNumber) {
    try {
      const { searchResult, warnings } = await explorePatents(strategy);
      return {
        ...state, searchResult, retrievalWarnings: warnings,
        retrievalRounds: [{ routeId: "manual", label: searchModes[options.mode], status: "completed",
          total: searchResult.total, returned: searchResult.items.length }],
        candidateScreening: searchResult.items.map(({ id }) => ({ id, proceed: true, reason: "供选择比对", matchedFeatureIds: [] })),
      };
    } catch (error) {
      assertOperationActive();
      if (options.mode === "semantic" || !(error instanceof OpenSearchNotConfiguredError || error instanceof OpenSearchUnavailableError))
        throw error;
    }
  }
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
    retrievalWarnings: [...(options?.mode === "hybrid" ? ["混合检索暂不可用，本轮只按检索式匹配。"] : []), ...(result.degradationNotice ? [result.degradationNotice] : []), ...(result.retrieval?.warnings || [])].slice(0, 20),
    candidateScreening: items.map(({ id }) => ({ id, proceed: true, reason: "符合检索条件，供选择比对", matchedFeatureIds: [] })),
  };
}
