import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import type { SearchStrategy } from "../../contracts/agent";
import { formulaCountKey, formulaEntries, formulaMethod, type FormulaType } from "../../domain/formula-set";
import { retrievalUnits, semanticQueryText, sourceUnits, vectorText } from "../../domain/search-units";
import { scopeCodes, type ExplorationSnapshot, type ResultPage } from "../../contracts/exploration";
import { parsePatentFormula, type PatentFormulaNode } from "../../domain/formula";
import { independentFormulaGroups } from "../../domain/formula-groups";
import { filtersFor, formulaToQuery, sourceFields } from "../../domain/query";
import { createSearchRequest, embedPatentQuery, OpenSearchNotConfiguredError, type Json, type SearchRequest } from "./client";
import { getPatentSearchConfig, type PatentSearchConfig } from "./config";
import { toPatent } from "./search";
import { searchPatentVectors } from "./vector";
import { passageMatcher, reviewCandidates, reviewedQuery } from "./passage-review";

type Vector = ExplorationSnapshot["vectors"][number];
type Hit = Parameters<typeof toPatent>[0] & { sort: [number, string] };
const none = { match_none: {} };
const anyOf = (clauses: Json[]) => clauses.length ? { bool: { should: clauses, minimum_should_match: 1 } } : none;

// 语义可以补充未命中全文关键词的文献。保留 NOT 的整棵子树及字段、分类的原始括号关系。
export function semanticConstraint(node: PatentFormulaNode, strict: boolean): Json {
  if (node.type === "not") return formulaToQuery(node);
  if (node.type === "term") return node.field === "FULL" || (!strict && node.field === "IPC")
    ? { match_all: {} } : formulaToQuery(node);
  const children = [semanticConstraint(node.left, strict), semanticConstraint(node.right, strict)];
  return node.type === "and" ? { bool: { filter: children } } : anyOf(children);
}

// 仅将向量索引能执行的 IPC 布尔条件前置。OR 中存在无范围分支时不能收窄整组。
export function vectorIpcScope(node: PatentFormulaNode, negative = false): Json | undefined {
  if (node.type === "not") return vectorIpcScope(node.child, !negative);
  if (node.type === "term") {
    if (node.field !== "IPC") return;
    const query = formulaToQuery(node);
    return negative ? { bool: { must_not: [query] } } : query;
  }
  const left = vectorIpcScope(node.left, negative), right = vectorIpcScope(node.right, negative);
  if ((node.type === "and") !== negative)
    return left && right ? { bool: { filter: [left, right] } } : left || right;
  return left && right ? anyOf([left, right]) : undefined;
}

function searchUnits(strategy: SearchStrategy) {
  return retrievalUnits(strategy).map(unit => {
    const node = unit.formula ? parsePatentFormula(unit.formula, "FULL") : null;
    // 已分开配置的三种检索式只约束文字通道。全局筛选条件仍对两路生效。
    const independent = (unit.formulaSet || unit.combinedFeatures) && strategy.formulaLabels?.formula === strategy.formula;
    return { ...unit, node, semanticNode: independent ? null : node };
  });
}

type Dependencies = {
  excludeRound?: Json; request?: SearchRequest; config?: PatentSearchConfig; embed?: (text: string) => Promise<number[]>;
  pageSize?: number;
};

async function recallUnits(strategy: SearchStrategy, config: PatentSearchConfig, dependencies: Dependencies, units: ReturnType<typeof searchUnits>) {
  const options = strategy.exploration!;
  const strict = options.ipcPolicy === "strict";
  const warnings = new Set<string>();
  const rows = units.map(() => ({ vectors: [] as Vector[], status: "skipped", partial: false }));
  let next = 0;
  const active = units.filter(unit => !unit.lexicalOnly).length;
  if (!active) return { vectors: [], warnings: [], status: "skipped", partial: false };
  const budget = Math.min(config.semanticBudget ?? 2048, Math.floor(20000 / active));
  async function worker() {
    while (next < units.length) {
      const index = next++, unit = units[index], row = rows[index];
      if (unit.lexicalOnly) continue;
      assertOperationActive();
      const deadline = AbortSignal.timeout(config.timeoutMs);
      const request = dependencies.request ?? createSearchRequest(config, deadline);
      const embed = dependencies.embed ?? ((input: string) => embedPatentQuery(input, config, deadline));
      const params = { ...strategy, formula: undefined, ipcCodes: strict ? scopeCodes(options.ipc) : [] };
      const scope = unit.semanticNode ? vectorIpcScope(unit.semanticNode) : undefined;
      const recall = (text: string, within?: string[]) => searchPatentVectors(
        { ...params, keywords: [text] }, config, request, embed, undefined,
        { budget, hybrid: options.mode === "hybrid", scope: within ? { bool: { filter: [...(scope ? [scope] : []), { terms: { patent_id: within } }] } } : scope });
      try {
        const text = semanticQueryText(unit);
        if (text.length < (unit.members?.join("\n") ?? vectorText(unit)).length) warnings.add("语义检索已截取过长的技术描述。");
        const result = await recall(text);
        row.status = result.status;
        row.partial = !!result.truncated;
        if (result.status !== "ready" && result.status !== "empty") continue;
        // AND 先按组合召回，再只在同一批候选内核查特征覆盖，单项高分不能单独引入文献。
        let ids = result.ids;
        if (unit.members && ids.length) {
          for (const member of unit.members) {
            assertOperationActive();
            const check = await recall(member, ids);
            if (check.status !== "ready" && check.status !== "empty") throw new Error("特征覆盖核验未完成");
            if (check.truncated) row.partial = true;
            const covered = new Set(check.ids);
            ids = ids.filter(id => covered.has(id) && check.versions?.[id] === result.versions?.[id]);
            if (!ids.length) break;
          }
        }
        row.vectors = ids.flatMap(id => result.versions?.[id]
          ? [{ id, version: result.versions[id], ...(unit.id !== "manual" ? { unit: index } : {}) }] : []);
      } catch {
        assertOperationActive();
        row.status = "error";
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(units.length, 3) }, worker));
  const failed = rows.filter((row, i) => !units[i].lexicalOnly && !["ready", "empty"].includes(row.status));
  if (failed.length && options.mode === "semantic") throw new Error("语义检索暂不可用，请检查向量索引和模型服务后重试");
  if (failed.length) warnings.add(failed.length === active ? "语义检索暂不可用，本轮仅显示检索式命中结果。"
    : "部分语义检索未完成，已保留检索式和可用的语义结果。");
  if (rows.some(row => row.partial)) warnings.add("语义候选仍有相关结果，已达到本轮资源预算或时限。可缩小检索范围后重试。");
  return { vectors: rows.flatMap(row => row.vectors), warnings: [...warnings],
    status: failed.length === active ? failed[0].status : "ready",
    partial: rows.some(row => row.partial) || failed.length > 0 };
}

function semanticCandidates(vectors: Vector[], node: PatentFormulaNode | null): Json {
  if (!vectors.length) return none;
  return { bool: { filter: [
    { terms: { patent_id: vectors.map(item => item.id) } },
    ...(node ? [semanticConstraint(node, true)] : []),
    { script: { script: {
      source: "doc['content_version'].size() > 0 && doc['content_version'].value.toString().equals(params.versions[doc['patent_id'].value])",
      params: { versions: Object.fromEntries(vectors.map(item => [item.id, item.version])) },
    } } },
  ] } };
}

// 按当时的向量快照和完整检索式计算集合差，不能只比较两轮首页，也不能用总数之差代替新增数。
export function roundMembership(strategy: SearchStrategy, saved: ExplorationSnapshot): Json {
  const options = strategy.exploration;
  if (!options || strategy.docNumber) throw new Error("这轮检索不支持比较");
  const strict = options.ipcPolicy === "strict";
  const units = searchUnits(strategy);
  const keyword = options.mode === "semantic" ? none
    : anyOf(units.filter(unit => !unit.semanticOnly).map(unit => unit.node ? formulaToQuery(unit.node) : { match_all: {} }));
  return { bool: { filter: [
    ...filtersFor({ ...strategy, ipcCodes: strict ? scopeCodes(options.ipc) : [] }),
    anyOf([keyword, ...units.map((unit, index) => options.mode === "formula" || unit.lexicalOnly ? none : semanticCandidates(
      saved.vectors.filter(vector => (vector.unit ?? 0) === index), unit.semanticNode))]),
  ] } };
}

export async function explorePatents(strategy: SearchStrategy, page: ResultPage = {}, saved?: ExplorationSnapshot,
  dependencies: Dependencies = {}) {
  const pageSize = dependencies.pageSize ?? 10;
  const config = dependencies.config ?? getPatentSearchConfig();
  if (!config) throw new OpenSearchNotConfiguredError();
  const options = strategy.exploration;
  if (!options || strategy.docNumber) throw new Error("检索方式无效");
  const { mode, ipcPolicy } = options;
  // 兼容旧轮次原有的相关性游标。新轮次以最强语义路线为主，相关路线只少量加分。
  const current = !saved || saved.ranking === 2;
  const strict = ipcPolicy === "strict";
  const codes = scopeCodes(options.ipc);
  const filters = filtersFor({ ...strategy, ipcCodes: strict ? codes : [] });
  if (dependencies.excludeRound) filters.push({ bool: { must_not: [dependencies.excludeRound] } });
  const units = searchUnits(strategy);
  const recalled = !saved && mode !== "formula" ? await recallUnits(strategy, config, dependencies, units) : undefined;
  const vectors = mode === "formula" ? [] : saved?.vectors ?? recalled?.vectors ?? [];
  const warnings = recalled?.warnings ?? [];
  const status = saved?.status ?? recalled?.status ?? "skipped";
  const ranks = new Map<string, number>();
  const routeMap = new Map<string, Json>();
  const aggregations: Record<string, Json> = {};
  const planned = units.some(unit => unit.id !== "manual");
  const groups = units[0].id === "manual" && mode !== "semantic" ? independentFormulaGroups(strategy.formula || "") : [];
  const branches = groups.map(formula => formulaToQuery(parsePatentFormula(formula, "FULL")));
  const named = (clause: Json, id: string) => ({ bool: { must: [clause], _name: id } });
  const parts = units.map((unit, index) => {
    const subset = unit.lexicalOnly ? [] : vectors.filter(vector => (vector.unit ?? 0) === index);
    subset.forEach(({ id }, rank) => ranks.set(id, Math.min(rank + 1, ranks.get(id) ?? Infinity)));
    const lexical = mode === "semantic" || unit.semanticOnly ? none : branches.length
      ? anyOf(branches.map((branch, i) => named(branch, "formula-group:" + i)))
      : unit.node ? formulaToQuery(unit.node) : { match_all: {} };
    const semantic = semanticCandidates(subset, unit.semanticNode);
    const key = unit.id + ":keyword", sim = unit.id + ":semantic";

    if (planned) {
      aggregations[key] = lexical;
      aggregations[sim] = semantic;
      aggregations[unit.id + ":both"] = { bool: { filter: [lexical, semantic] } };
    }
    const ranked = subset.length ? { function_score: {
      query: semantic,
      script_score: { script: {
        source: "60.0 / (60.0 + params.ranks[doc['patent_id'].value])",
        params: { ranks: Object.fromEntries(subset.map(({ id }, rank) => [id, rank + 1])) },
      } }, boost_mode: "replace",
    } } : none;
    return { lexical, semantic, ranked };
  });
  const paired = new Map<string, Json>();
  const sources = sourceUnits(units);
  const typeFilters = new Map<string, Json[]>();
  function countBranch(route: string, type: FormulaType | "formula", clause: Json, pair?: Json) {
    if (saved || type === "formula") return;
    for (const [both, query] of [[false, clause], [true, pair]] as const) {
      if (!query) continue;
      const key = formulaCountKey(type, "", both);
      const group = typeFilters.get(key) ?? [];
      group.push(query);
      typeFilters.set(key, group);
      // 各特征的计数和跨特征的并集都沿用分页筛选的条件。
      if (sources.length > 1 || branches.length) aggregations[formulaCountKey(type, route, both)] = query;
    }
  }
  const textBranches: Json[][] = units.map(() => []);
  const semanticNames: string[][] = units.map(() => []);
  const intersect = (a: Json, b: Json): Json => ({ bool: { filter: [a, b] } });
  for (const { unit, lexicalIndex, semanticIndex } of sources) {
    const sim = unit.id + ":semantic";
    const meaning = parts[semanticIndex]?.semantic;
    if (meaning && mode !== "formula") {
      routeMap.set(sim, meaning);
      semanticNames[semanticIndex].push(sim);
    }
    if (lexicalIndex < 0) continue;
    const aggregate = parts[lexicalIndex].lexical;
    const register = (id: string, clause: Json, type: FormulaType | "formula") => {
      routeMap.set(id, clause);
      if (meaning && mode === "hybrid") paired.set(id, intersect(clause, meaning));
      if (!branches.length) countBranch(unit.id, type, clause, paired.get(id));
    };
    if (unit.formulaSet) {
      const variants = formulaEntries(unit.formulaSet).map(({ type, formula }) => {
        const id = unit.id + ":" + type;
        const branch = formulaToQuery(parsePatentFormula(formula, "FULL"));
        register(id, units[lexicalIndex].combinedFeatures ? intersect(aggregate, branch) : branch, type);
        return named(branch, id);
      });
      textBranches[lexicalIndex].push(anyOf(variants));
    } else {
      const id = unit.id + ":keyword";
      register(id, aggregate, !saved && planned && !branches.length && unit.formula ? formulaMethod(unit.formula) : "formula");
      if (planned && !branches.length) textBranches[lexicalIndex].push(named(aggregate, id));
    }
  }
  if (!saved) {
    branches.forEach((branch, i) => countBranch("formula-group:" + i, formulaMethod(groups[i]), branch));
    for (const [key, clauses] of typeFilters) aggregations[key] = anyOf(clauses);
  }
  // 以原式评分，命中标记不叠加分值。AND 组合的所有子特征必须同时符合原式。
  const textQueries = parts.map(({ lexical }, i) => {
    const tags = textBranches[i];
    if (!tags.length) return lexical;
    if (!units[i].formulaSet && !units[i].combinedFeatures) return tags[0];
    return { bool: { must: [lexical], filter: tags } };
  });
  const lexical = anyOf(parts.map(part => part.lexical));
  const semantic = anyOf(parts.map(part => part.semantic));
  const namedLexical = named(anyOf(textQueries), "lexical");
  const vectorQueries = parts.map(({ ranked }, i) =>
    planned && semanticNames[i].length ? named(ranked, semanticNames[i][0]) : ranked);
  const namedSemantic = named(current && parts.length > 1
    ? { dis_max: { queries: vectorQueries, tie_breaker: 0.1 } } : anyOf(vectorQueries), "semantic");
  const solution = units.findIndex(unit => unit.id === "solution");
  const split = current && mode === "hybrid" && solution >= 0 && (saved ? !!saved.layers : !recalled?.partial);
  const primary = anyOf([lexical, ...(solution >= 0 ? [parts[solution].semantic] : [])]);
  const layer = page.layer ?? (page.routes?.length || page.channel && page.channel !== "all" ? "all" : "main");
  // 全文精确组合保留独立权重。纯 IPC 不充当技术词证据。
  const matcher = current ? passageMatcher(strategy.formula ? parsePatentFormula(strategy.formula, "FULL") : null,
    mode === "semantic" ? options.semanticText : "") : undefined;
  const scoring = mode === "hybrid" && vectors.length ? {
    function_score: { query: namedLexical, script_score: { script: { source: matcher
      ? "1.6 * _score / (8.0 + _score)" : "_score / (8.0 + _score)" } }, boost_mode: "replace" },
  } : namedLexical;
  // 优先分类只给已经匹配对应路线的文献加分，不能绕过 must，也不充当向量过滤条件。
  const preferred = ipcPolicy === "prefer" ? filtersFor({ ipcCodes: codes }) : [];
  units.forEach((unit, index) => {
    if (!unit.preferredIpc?.length) return;
    const { lexical, semantic } = parts[index];
    preferred.push({ bool: { filter: [anyOf([lexical, semantic]), ...filtersFor({ ipcCodes: unit.preferredIpc })] } });
  });
  // 先在同一特征内取交集，再合并各特征。指定类型也必须和该特征的语义命中配对。
  const overlap = intersect(lexical, semantic);
  const pairedUnits = new Map<number, number>();
  for (const { lexicalIndex, semanticIndex } of sources)
    if (lexicalIndex >= 0 && semanticIndex >= 0) pairedUnits.set(lexicalIndex, semanticIndex);
  const both = anyOf([...pairedUnits].map(([text, vector]) => intersect(parts[text].lexical, parts[vector].semantic)));
  if (page.channel === "both" && !page.routes?.length) filters.push(both);
  if (page.channel === "keyword") filters.push(lexical);
  if (page.channel === "semantic") filters.push(semantic);
  if (page.channel === "extra") filters.push({ bool: { filter: [semantic], must_not: [lexical] } });
  if (page.routes?.length) {
    const routes = page.channel === "both" ? paired : routeMap;
    if (page.channel !== "both") branches.forEach((branch, index) => routes.set("formula-group:" + index, branch));
    filters.push(anyOf(page.routes.map(id => routes.get(id) ?? none)));
  }
  if (page.filter?.trim()) {
    const term = page.filter.trim();
    const digits = term.toUpperCase().replace(/^CN/, "").replace(/^(\d+)[A-Z]\d?$/, "$1");
    filters.push(anyOf([
      { multi_match: { query: term, type: "phrase", fields: ["title", "abstract", "applicant"] } },
      { prefix: { ipc_codes: term.toUpperCase() } },
      ...(/^\d+$/.test(digits) ? [{ prefix: { doc_number: digits } }, { prefix: { doc_number: "CN" + digits } }] : []),
    ]));
  }
  const newest = strategy.sortBy === "pub_date_desc";
  // 每个 OpenSearch 请求单独计时。正文库临时不可用时仍允许最终查询执行。
  const request = dependencies.request ?? createSearchRequest(config);
  const query = { bool: {
      must: [anyOf([scoring, namedSemantic])], filter: filters,
      ...(preferred.length ? { should: [{ constant_score: { filter: anyOf(preferred), boost: 1 } }] } : {}),
  } };
  const review = saved?.review ?? (!saved && matcher && config.evidenceLimit
    ? await reviewCandidates(request, config.textIndex, query, matcher, config.evidenceLimit, config.timeoutMs)
    : undefined);
  if (split) aggregations.main = primary;
  if (mode === "hybrid" && units.length > 1) aggregations.overlap = overlap;
  const reviewed = reviewedQuery(query, review, mode === "semantic");
  // 查看全部时保留主结果的优先级，单特征近似不能靠语义排名挤走多路命中的原文线索。
  const ranked = split && layer === "all" && !page.routes?.length && (!page.channel || page.channel === "all") ? { function_score: {
    query: reviewed, functions: [{ filter: primary, weight: 2 }], boost_mode: "multiply",
  } } : reviewed;
  const response = await request(config.textIndex + "/_search", {
    size: pageSize + 1, track_total_hits: true, _source: sourceFields,
    query: ranked,
    // 分层只影响本页命中和总数。聚合与轮次比较始终使用未截断的完整集合。
    ...(split && layer !== "all" ? { post_filter: layer === "main" ? primary : { bool: { must_not: [primary] } } } : {}),
    ...(!saved && (mode === "hybrid" || planned || branches.length) ? { aggs: { sources: {
      filters: { filters: { keyword: lexical, semantic, both, ...aggregations } },
    } } } : {}),
    sort: [
      !strategy.sortBy || strategy.sortBy === "relevance" ? { _score: "desc" }
        : { pub_date: { order: newest ? "desc" : "asc", missing: newest ? -62135596800000 : 253402300799999 } },
      { patent_id: "asc" },
    ],
    ...(page.cursor ? { search_after: page.cursor } : {}),
    ...(strategy.formula ? { highlight: {
      pre_tags: [""], post_tags: [""], highlight_query: lexical,
      fields: { title: { number_of_fragments: 1 }, abstract: { fragment_size: 160, number_of_fragments: 1 } },
    } } : {}),
  });
  const { hits, total } = response.hits as { hits: Hit[]; total: { value: number } };
  const counts = (response.aggregations as { sources: { buckets: Record<string, { doc_count: number }> } } | undefined)?.sources.buckets;
  const exploration: ExplorationSnapshot = {
    ranking: current ? 2 : undefined, review,
    vectors, status, partial: saved?.partial ?? recalled?.partial,
    formulaCounts: saved?.formulaCounts ?? (counts && typeFilters.size ? Object.fromEntries(
      Object.entries(counts).filter(([key]) => key.startsWith("type:") || key.startsWith("paired:"))
        .map(([key, bucket]) => [key, bucket.doc_count]),
    ) : undefined),
    counts: saved?.counts ?? (planned && counts ? Object.fromEntries(sources.map(({ unit, lexicalIndex, semanticIndex }) => {
      // AND 组合可能共享整式，也可能只有部分特征保留语义输入。
      const text = units[lexicalIndex]?.id, meaning = units[semanticIndex]?.id;
      return [unit.id, {
        keyword: text ? counts[text + ":keyword"]?.doc_count ?? 0 : 0,
        semantic: meaning ? counts[meaning + ":semantic"]?.doc_count ?? 0 : 0,
        both: text && meaning ? counts[text === meaning ? text + ":both" : "both"]?.doc_count ?? 0 : 0,
      }];
    })) : undefined),
    keyword: saved?.keyword ?? counts?.keyword.doc_count ?? (mode === "formula" ? total.value : 0),
    semantic: saved?.semantic ?? counts?.semantic.doc_count ?? (mode === "semantic" ? total.value : 0),
    both: saved?.both ?? counts?.both.doc_count ?? 0,
    overlap: saved?.overlap ?? counts?.overlap?.doc_count,
    next: hits.length > pageSize ? hits[pageSize - 1].sort : undefined,
  };
  if (split) {
    const main = counts?.main?.doc_count ?? total.value;
    exploration.layers = saved?.layers ?? { main, expanded: Math.max(0, exploration.keyword + exploration.semantic - (exploration.overlap ?? exploration.both) - main) };
  }
  const passages = new Map(review?.passages.map(item => [item.id, item]));
  const items = hits.slice(0, pageSize).map(hit => {
    const matched = new Set(hit.matched_queries);
    for (const names of semanticNames) {
      if (names.length > 1 && matched.has(names[0])) names.forEach(name => matched.add(name));
    }
    const routes = [...matched].filter(id => {
      if (units[0].combinedFeatures && !id.endsWith(":semantic") && !matched.has("lexical")) return false;
      return id.startsWith("formula-group:") || (planned && routeMap.has(id));
    });
    if (units[0].id === "manual" && matched.has("lexical") && !routes.some(id => id.startsWith("formula-group:") || id === "manual:keyword")) routes.push("manual:keyword");
    if (!planned && matched.has("semantic")) routes.push("manual:semantic");
    const patent = toPatent(hit, [...(matched.has("lexical") ? ["keyword" as const] : []), ...(matched.has("semantic") ? ["semantic" as const] : [])]);
    const evidence = passages.get(patent.id);
    if (evidence && evidence.version === hit._source.content_version) {
      const { section, location, excerpt, terms } = evidence;
      patent.passage = { section, location, excerpt, terms };
    }
    return { ...patent, retrievalRouteIds: routes, semanticRank: matched.has("semantic") ? ranks.get(patent.id) : undefined };
  });
  return { searchResult: { items, exploration, total: total.value, limit: pageSize, offset: 0 }, warnings };
}
