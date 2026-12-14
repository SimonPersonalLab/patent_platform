import type { BackfillState } from "./backfill";
import type { PatentSearchConfig } from "./config";
import {
  createSearchRequest,
  isMissingIndex,
  type SearchRequest,
} from "./client";

/** 完整数量核对后才能原子切换别名，构建中的索引不承接日常检索。 */
export async function activatePatentTextIndex(
  state: BackfillState,
  config: PatentSearchConfig,
  alias: string,
  request: SearchRequest = createSearchRequest(config),
) {
  if (
    state.stage !== "complete" ||
    state.index !== config.textIndex ||
    state.indexedCount === undefined ||
    state.indexedCount !== state.sourceCount ||
    alias === config.textIndex ||
    !/^[a-z0-9][a-z0-9_.-]*$/.test(alias)
  )
    throw new Error("索引未完整核对或别名无效，不能切换业务检索");
  if ((await request("")).cluster_uuid !== state.clusterUuid)
    throw new Error("目标集群与构建记录不一致，不能切换业务检索");
  if (
    (await request(`${config.textIndex}/_count`)).count !== state.indexedCount
  )
    throw new Error("完成后的索引数量已变化，不能自动切换业务检索");
  const actions: Record<string, unknown>[] = [];
  try {
    const current = await request(`${alias}/_alias`);
    for (const [index, value] of Object.entries(current)) {
      if ((value as { aliases?: Record<string, unknown> }).aliases?.[alias])
        actions.push({ remove: { index, alias } });
    }
  } catch (error) {
    if (!isMissingIndex(error)) throw error;
  }
  actions.push({ add: { index: config.textIndex, alias } });
  await request("_aliases", { actions });
  return { alias, index: config.textIndex, count: state.indexedCount };
}
