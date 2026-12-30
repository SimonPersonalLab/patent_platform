import type { PatentSearchParams, PatentSearchResponse, PatentSearchResult } from "../../contracts/search";
import {
  createSearchRequest,
  embedPatentQuery,
  type Json,
  type SearchRequest,
} from "./client";
import { getPatentSearchConfig, type PatentSearchConfig } from "./config";
import { filtersFor, lexicalQuery, searchSort, sourceFields } from "../../domain/query";
import { independentFormulaGroups } from "../../domain/formula-groups";
import {
  searchPatentVectors,
  type VectorResult,
  VectorReadinessCache,
} from "./vector";

interface Hit {
  sort?: Array<string | number | null>;
  _source: Record<string, unknown>;
  matched_queries?: string[];
  highlight?: Record<string, string[]>;
}
interface Hits {
  hits: Hit[];
  total?: number | { value: number; relation: string };
}
const hitsOf = (response: Json) => (response.hits as Hits)?.hits || [];
const idOf = (hit: Hit) => String(hit._source.patent_id || "");

export function fusePatentRanks(lists: string[][], constant = 60) {
  const scores = new Map<string, number>();
  for (const list of lists)
    [...new Set(list)].forEach((id, rank) =>
      scores.set(id, (scores.get(id) || 0) + 1 / (constant + rank + 1)),
    );
  return [...scores]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

export function toPatent(
  hit: Hit,
  sources: Array<"keyword" | "semantic">,
  routeNames?: ReadonlyMap<string, string>,
): PatentSearchResult {
  const value = hit._source;
  const retrievalRouteIds: string[] = [];
  if (routeNames && Array.isArray(hit.matched_queries)) {
    const matched = new Set(hit.matched_queries);
    for (const [name, routeId] of routeNames)
      if (matched.has(name)) retrievalRouteIds.push(routeId);
  }
  return {
    id: idOf(hit),
    docNumber: String(value.doc_number || ""),
    country: String(value.country || ""),
    kind: String(value.kind || ""),
    title: String(value.title || ""),
    abstract: String(value.abstract || ""),
    appDate: String(value.app_date || ""),
    pubDate: String(value.pub_date || ""),
    applicant: Array.isArray(value.applicant)
      ? value.applicant.join("; ")
      : String(value.applicant || ""),
    ipcCodes: Array.isArray(value.ipc_codes) ? value.ipc_codes.map(String) : [],
    matchSources: sources,
    ...(retrievalRouteIds.length ? { retrievalRouteIds } : {}),
    ...(hit.highlight ? { matchedSnippets: hit.highlight } : {}),
  };
}

interface Dependencies {
  request?: SearchRequest;
  lexicalQueryOverride?: Json;
  /** 仅解析本次查询注册的名称，排除 lexical 等内部标记。 */
  routeNames?: ReadonlyMap<string, string>;
  embed?: (text: string) => Promise<number[]>;
  readinessCache?: VectorReadinessCache;
}

function tracedFormulaQuery(params: PatentSearchParams) {
  if (!params.traceFormulaGroups || !params.formula) return;
  const groups = independentFormulaGroups(params.formula);
  if (groups.length < 2) return;
  const routeNames = new Map<string, string>();
  const clauses = groups.map<Json>((formula, index) => {
    const name = `formula-group:${index}`;
    routeNames.set(name, name);
    return { bool: { must: [lexicalQuery({ ...params, formula })], _name: name } };
  });
  // 按原解析器的左结合顺序取并集。每组参与打分一次，不另加用于归因的 should 条件。
  const query = clauses.reduce((left, right) => ({
    bool: { should: [left, right], minimum_should_match: 1 },
  }));
  return { query, routeNames };
}

export async function searchOpenSearchPatents(
  params: PatentSearchParams,
  config: PatentSearchConfig,
  dependencies: Dependencies = {},
): Promise<PatentSearchResponse> {
  const limit = params.limit ?? 20;
  const offset = params.offset ?? 0;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    (!params.browseAll && offset + limit > 10000)
  )
    throw new Error("分页范围无效；最多查询前 10000 条结果");
  const windowSize = Math.max(config.candidateLimit, offset + limit);
  const deadline = AbortSignal.timeout(
    Math.min(params.timeoutMs || config.timeoutMs, config.timeoutMs),
  );
  const request = dependencies.request || createSearchRequest(config, deadline);
  const traced = dependencies.lexicalQueryOverride ? undefined : tracedFormulaQuery(params);
  const query = dependencies.lexicalQueryOverride ?? traced?.query ?? lexicalQuery(params);
  const routeNames = traced?.routeNames ?? dependencies.routeNames;
  const filters = filtersFor(params);
  const index = config.textIndex;
  const warnings: string[] = [];
  const vectorTask = searchPatentVectors(
    params,
    config,
    request,
    dependencies.embed || ((text) => embedPatentQuery(text, config, deadline)),
    dependencies.readinessCache,
  ).catch((error: unknown): VectorResult => {
    warnings.push("语义匹配暂不可用，已显示关键词检索结果。");
    console.warn(
      "专利向量通道失败：",
      error instanceof Error ? error.message : "未知错误",
    );
    return { status: "error", ids: [] };
  });
  const [lexical, vector] = await Promise.all([
    params.browseAll
      ? Promise.resolve({ hits: { hits: [] } })
      : request(`${index}/_search`, {
          size: windowSize,
          _source: sourceFields,
          query: { bool: { must: [query], filter: filters } },
          sort: searchSort(params),
          track_total_hits: params.includeTotal === false ? false : 10000,
          highlight: {
            pre_tags: [""],
            post_tags: [""],
            fields: {
              title: { number_of_fragments: 1, fragment_size: 180 },
              abstract: { number_of_fragments: 1, fragment_size: 180 },
            },
          },
        }),
    vectorTask,
  ]);
  const keywordHits = hitsOf(lexical);
  const keywordIds = [...new Set(keywordHits.map(idOf).filter(Boolean))];
  // 只回查有限候选，统一校验最新过滤条件及“全部关键词”，排除孤立或过期的向量记录。
  let semanticHits: Hit[] = [];
  if (vector.ids.length) {
    try {
      const response = await request(`${index}/_search`, {
        size: vector.ids.length,
        _source: sourceFields,
        track_total_hits: false,
        query: {
          bool: {
            filter: [...filters, { terms: { patent_id: vector.ids } }],
            ...(params.keywordMatch === "all" ||
            params.keywordExpression ||
            params.keywordGroups ||
            params.browseAll
              ? { must: [query] }
              : {}),
            should: [{ bool: { must: [query], _name: "lexical" } }],
            minimum_should_match: 0,
          },
        },
      });
      const byId = new Map(hitsOf(response).map((hit) => [idOf(hit), hit]));
      semanticHits = vector.ids.flatMap((id) => {
        const hit = byId.get(id);
        return hit &&
          String(hit._source.content_version || "") === vector.versions?.[id]
          ? [hit]
          : [];
      });
    } catch {
      vector.status = "error";
      warnings.push("语义候选校验失败，已显示关键词检索结果。");
    }
  }
  const semanticIds = semanticHits.map(idOf);
  if (params.browseAll) {
    let after: unknown;
    if (params.cursor) {
      try {
        after = JSON.parse(
          Buffer.from(params.cursor, "base64url").toString("utf8"),
        );
      } catch {
        throw new Error("分页游标无效");
      }
      if (
        !Array.isArray(after) ||
        after.length !== 2 ||
        !after.every(
          (value) =>
            value === null ||
            typeof value === "number" ||
            typeof value === "string",
        )
      )
        throw new Error("分页游标无效");
    }
    // 将有限语义召回与完整关键词匹配集合合并，按所选顺序分页；不截断词法结果。
    const response = await request(`${index}/_search`, {
      size: limit + 1,
      _source: sourceFields,
      query: {
        bool: {
          filter: params.semanticOnly
            ? [...filters, semanticIds.length ? { terms: { patent_id: semanticIds } } : { match_none: {} }]
            : filters,
          should: [
            { bool: { must: [query], _name: "lexical" } },
            ...(semanticIds.length
              ? [{ terms: { patent_id: semanticIds } }]
              : []),
          ],
          minimum_should_match: 1,
        },
      },
      sort: params.sortBy === "relevance" ? [{ _score: "desc" }, { patent_id: "asc" }] : [
        {
          // 年 0001 的毫秒值可被 JSON 精确往返，避免默认缺失值的 int64 哨兵损坏游标。
          app_date: {
            order: params.sortBy === "pub_date_asc" ? "asc" : "desc",
            missing: params.sortBy === "pub_date_asc" ? 253402300799999 : -62135596800000,
            unmapped_type: "date",
          },
        },
        { patent_id: "asc" },
      ],
      ...(after ? { search_after: after } : {}),
      track_total_hits: true,
    });
    const hits = hitsOf(response);
    const page = hits.slice(0, limit);
    const count = (response.hits as Hits)?.total;
    const total =
      typeof count === "number" ? count : (count?.value ?? page.length);
    const lastSort = page.at(-1)?.sort;
    return {
      total,
      totalIsExact: typeof count === "number" || count?.relation === "eq",
      limit,
      offset,
      paginatedAll: true,
      ...(hits.length > limit && lastSort
        ? {
            nextCursor: Buffer.from(JSON.stringify(lastSort)).toString(
              "base64url",
            ),
          }
        : {}),
      items: page.map((hit) =>
        toPatent(
          hit,
          semanticIds.includes(idOf(hit))
            ? [
                ...(hit.matched_queries?.includes("lexical")
                  ? ["keyword" as const]
                  : []),
                "semantic",
              ]
            : ["keyword"],
          routeNames,
        ),
      ),
      retrieval: {
        backend: "opensearch",
        vector: { status: vector.status, count: semanticIds.length },
        warnings,
        windowed: false,
      },
    };
  }
  const byId = new Map(
    [...semanticHits, ...keywordHits].map((hit) => [idOf(hit), hit]),
  );
  let ranked = semanticIds.length
    ? fusePatentRanks([keywordIds, semanticIds])
    : keywordIds;
  const keywordSet = new Set(keywordIds);
  const semanticSet = new Set(semanticIds);
  if (
    semanticIds.length &&
    params.sortBy !== "relevance" &&
    !params.boundedRecall
  ) {
    ranked.sort((a, b) => {
      const left = String(byId.get(a)?._source.pub_date || "");
      const right = String(byId.get(b)?._source.pub_date || "");
      if (!left || !right) return left ? -1 : right ? 1 : a.localeCompare(b);
      return (
        (params.sortBy === "pub_date_asc"
          ? left.localeCompare(right)
          : right.localeCompare(left)) || a.localeCompare(b)
      );
    });
  }
  const totalValue = (lexical.hits as Hits)?.total;
  const lexicalTotal =
    typeof totalValue === "number"
      ? totalValue
      : (totalValue?.value ?? keywordIds.length);
  const extra = semanticHits.filter(
    (hit) =>
      !keywordSet.has(idOf(hit)) && !hit.matched_queries?.includes("lexical"),
  ).length;
  const exact =
    params.includeTotal !== false &&
    (typeof totalValue === "number" || totalValue?.relation === "eq");
  if (
    semanticIds.length &&
    params.sortBy === "relevance" &&
    offset + limit > config.candidateLimit
  )
    throw new Error(
      `融合排序最多浏览前 ${config.candidateLimit} 个候选，请缩小检索范围`,
    );
  if (semanticIds.length && params.sortBy === "relevance")
    ranked = ranked.slice(0, config.candidateLimit);
  const windowed = params.sortBy === "relevance" && semanticIds.length > 0;
  return {
    total: windowed ? ranked.length : lexicalTotal + extra,
    totalIsExact: exact && !windowed,
    limit,
    offset,
    items: ranked
      .slice(offset, offset + limit)
      .map((id) =>
        toPatent(byId.get(id)!, [
          ...(keywordSet.has(id) ? ["keyword" as const] : []),
          ...(semanticSet.has(id) ? ["semantic" as const] : []),
        ], routeNames),
      ),
    retrieval: {
      backend: "opensearch",
      vector: { status: vector.status, count: semanticIds.length },
      warnings,
      windowed,
    },
  };
}

export { getPatentSearchConfig };
