import type { SearchStrategy } from "../../contracts/agent";
import { explorationSnapshotSchema, resultPageSchema, type ExplorationSnapshot } from "../../contracts/exploration";
import type { PatentSearchResponse } from "../../contracts/search";
import { sharedSearch } from "../../domain/search-units";
import { explorePatents } from "./exploration";
import { getPatentSearchConfig } from "./config";
import { z } from "zod";

// 工作台和检索式沿用各自的翻页协议，实际召回与报告使用同一套查询。
export async function workspacePage(strategy: SearchStrategy, limit: number, page: {
  cursor?: string; routes?: string[]; saved?: ExplorationSnapshot; layer?: import("../../contracts/exploration").ResultPage["layer"];
} = {}): Promise<PatentSearchResponse> {
  const query = sharedSearch(strategy);
  const cursor = page.cursor ? resultPageSchema.shape.cursor.parse(JSON.parse(page.cursor)) : undefined;
  const { searchResult, warnings } = await explorePatents(query, { cursor, routes: page.routes, layer: page.layer }, page.saved, { pageSize: limit });
  const { exploration } = searchResult;
  return { ...searchResult, totalIsExact: true, paginatedAll: true,
    nextCursor: exploration.next ? JSON.stringify(exploration.next) : undefined,
    retrieval: { backend: "opensearch", vector: { status: exploration.status, count: exploration.semantic }, warnings } };
}

export function canExplore(strategy: SearchStrategy) {
  return !strategy.docNumber && !!(strategy.formula || strategy.keywords.length || strategy.exploration?.mode === "semantic")
    && !!getPatentSearchConfig();
}

// 只复用本人已保存的向量结果。筛选请求不能直接提交自定语义候选。
export async function savedRound(id: unknown, type: "search" | "search_formula") {
  const { getConversation } = await import("@/modules/conversations/server/service");
  const { getAnonymousResourceId } = await import("@/modules/conversations/server/anonymous-session");
  const conversation = await getConversation(await getAnonymousResourceId(), z.string().uuid().parse(id));
  if (!conversation || conversation.type !== type) throw new Error("检索记录已失效");
  return z.object({ exploration: explorationSnapshotSchema, strategy: z.unknown().optional() }).parse(conversation.searchResults);
}

export async function formulaPage(strategy: SearchStrategy | ((saved?: ExplorationSnapshot) => SearchStrategy), body: Record<string, unknown>) {
  const saved = body.roundId ? (await savedRound(body.roundId, "search_formula")).exploration : undefined;
  const routes = resultPageSchema.shape.routes.parse(body.routes);
  const cursor = z.string().max(512).optional().parse(body.cursor);
  const layer = resultPageSchema.shape.layer.parse(body.layer);
  const result = await workspacePage(typeof strategy === "function" ? strategy(saved) : strategy, 20, { cursor, routes, saved, layer });
  return { ...result, warnings: result.retrieval?.warnings ?? [], offset: body.offset ?? 0 };
}
