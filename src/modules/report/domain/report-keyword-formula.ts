import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildIpcFormula, KEYWORD_INPUT_ROUTE_ID, MAX_FORMULA_KEYWORDS, normalizeKeywordGroups, type KeywordRelationGroup } from "@/modules/patent-search/domain/formula-builder";
import { parsePatentFormula, type PatentFormulaNode } from "@/modules/patent-search/domain/formula";
import { keywordFields, normalizeIpc } from "@/modules/patent-search/domain/query";
import type { Json } from "@/modules/patent-search/contracts/opensearch";
import { keywordInputSchema } from "./keyword-input";

export type ReportSearchMode = "keywords" | "keywords_ipc" | "ipc";

type ReportRoute = { id?: string; purpose?: string; searchMode?: ReportSearchMode; savedKeywordFormula?: string; formulaMode?: "auto" | "manual"; formula?: string; keywords?: string[]; ipcCodes?: string[]; keywordGroups?: KeywordRelationGroup[]; keywordQuery?: { groups?: KeywordRelationGroup[] } };

const MAX_FEATURE_KEYWORDS = 8;

export function reportKeywordLimit(route: ReportRoute): number {
  return route.id === KEYWORD_INPUT_ROUTE_ID && route.purpose === "TOPIC" ? MAX_FORMULA_KEYWORDS : MAX_FEATURE_KEYWORDS;
}

export function reportSearchMode(route: ReportRoute): ReportSearchMode {
  if (route.searchMode) return route.searchMode;
  // 历史手动表达式保持用户已保存的IPC条件；自动式默认只使用关键词。
  if (route.formulaMode === "manual" && route.formula) {
    try { if (readReportFormula(route.formula, reportKeywordLimit(route)).ipcCodes.length) return "keywords_ipc"; } catch { /* 未保存草稿由编辑器校验 */ }
  }
  return "keywords";
}

export const reportIpcCodes = (route: ReportRoute) => reportSearchMode(route) === "keywords" ? [] : route.ipcCodes || [];

/** 优先使用编辑器中的分组（含手动清空），兼容旧记录只在已确认查询中保存分组的情况。 */
export const reportKeywordGroups = (route: ReportRoute) => route.keywordGroups ?? route.keywordQuery?.groups;

/** 普通报告以保存的检索式为准，兼容带 IPC/CPC 字段的历史检索式。 */
export function searchFormulaClassificationCodes(formula: string): string[] {
  let tree: PatentFormulaNode;
  try { tree = parsePatentFormula(formula); }
  catch { return []; }
  const codes = new Set<string>();
  function visit(node: PatentFormulaNode) {
    if (node.type === "term") {
      if (node.field === "IPC" || node.field === "CPC") codes.add(normalizeIpc(node.value));
    } else if (node.type === "not") {
      visit(node.child);
    } else {
      visit(node.left);
      visit(node.right);
    }
  }
  visit(tree);
  return [...codes];
}

/** 报告展示/复制使用无字段限定的简式；查询范围由后端结构化参数指定。 */
export function buildReportKeywordFormula(keywords: string[], ipcCodes: string[] = [], groups: KeywordRelationGroup[] = []) {
  const normalized = normalizeKeywordGroups(keywords, groups);
  if (!normalized.length) throw new Error("请至少保留一个关键词");
  const term = (word: string) => {
    const quoted = `"${word.replace(/"/g, "").replace(/\s+/g, " ").trim()}"`;
    return quoted;
  };
  const text = normalized.map(group => group.keywords.length > 1 ? `(${group.keywords.map(term).join(" OR ")})` : term(group.keywords[0])).join(" AND ");
  const codes = [...new Set(ipcCodes.map(code => code.replace(/\s+/g, "")).filter(Boolean))];
  return `(${text})${codes.length ? ` AND (${codes.join(" OR ")})` : ""}`;
}

/** 按当前关键词重建，历史报告打开后也立即使用简式。 */
export function reportFeatureFormula(route: ReportRoute) {
  if (route.formulaMode === "manual") return route.formula || "";
  if (route.searchMode === "ipc") return buildIpcFormula(route.ipcCodes || []);
  return route.keywords?.length ? buildReportKeywordFormula(route.keywords, reportIpcCodes(route), reportKeywordGroups(route)) : "";
}

/** 与逐特征检索保持一致，各技术特征取并集，每条表达式保留自己的括号和排除条件。 */
export function featurePlanFormula(plan: { routes: ReportRoute[] }, connector: "OR" | "AND" = "OR") {
  return plan.routes.map(reportFeatureFormula).filter(Boolean)
    .map(formula => `(${formula})`).join(` ${connector} `);
}

/** 简式中的关键词（含排除词）与分类号分别回写；布尔树保留完整括号和NOT含义。 */
export function readReportFormula(formula: string, keywordLimit = MAX_FEATURE_KEYWORDS, allowIpcOnly = false) {
  if (formula.replace(/"[^"\r\n]*"/g, "").includes("=")) throw new Error("请使用关键词、分类号和括号，不添加字段限定符。");
  const tree = parsePatentFormula(formula);
  const keywords: string[] = [], ipcCodes: string[] = [];
  function visit(node: PatentFormulaNode) {
    if (node.type === "term") {
      const list = node.field === "IPC" ? ipcCodes : keywords;
      const value = node.field === "IPC" ? normalizeIpc(node.value) : node.value.trim();
      if (value.length > (node.field === "IPC" ? 30 : 100)) throw new Error("关键词或分类号过长。");
      if (!list.some(term => term.toLowerCase() === value.toLowerCase())) list.push(value);
    } else if (node.type === "not") visit(node.child);
    else { visit(node.left); visit(node.right); }
  }
  visit(tree);
  if ((!keywords.length && !(allowIpcOnly && ipcCodes.length)) || keywords.length > keywordLimit) throw new Error(`每条检索式需保留1至${keywordLimit}个关键词。`);
  if (ipcCodes.length > 10) throw new Error("每条检索式最多保留10个IPC分类号。");
  return { tree, keywords, ipcCodes };
}

export function applyReportFormula<T extends ReportRoute & { keywords: string[]; ipcCodes: string[] }>(route: T, formula: string) {
  const { keywords, ipcCodes } = readReportFormula(formula, reportKeywordLimit(route), true);
  if (!keywords.length) {
    return { ...route, formula: formula.trim(), formulaMode: "manual" as const, searchMode: "ipc" as const,
      ipcCodes, ipcCandidates: undefined, keywordQuery: undefined, queryStatus: "pending_validation" as const };
  }
  const candidates = !ipcCodes.length && route.searchMode === "keywords" ? route.ipcCodes : ipcCodes;
  return { ...route, keywords, savedKeywordFormula: undefined, ipcCodes: candidates, formula: formula.trim(), formulaMode: "manual" as const,
    searchMode: ipcCodes.length ? "keywords_ipc" as const : "keywords" as const,
    keywordGroups: undefined, keywordQuery: undefined, ipcCandidates: undefined, keywordCandidates: undefined,
    keywordStatus: "ready" as const, queryStatus: "pending_validation" as const };
}

/** 切换方式时保留手动布尔逻辑；IPC候选不因停用而删除。 */
export function setReportSearchMode<T extends ReportRoute & { keywords: string[]; ipcCodes: string[] }>(route: T, searchMode: ReportSearchMode): T {
  const next = { ...route, searchMode, keywordGroups: reportKeywordGroups(route), keywordQuery: undefined, queryStatus: "pending_validation" as const };
  if (searchMode === reportSearchMode(route)) return { ...next, formula: reportFeatureFormula(next) };
  if (searchMode === "ipc") {
    const savedKeywordFormula = route.formulaMode === "manual" ? setReportSearchMode(route, "keywords").formula : undefined;
    const ipc = { ...next, savedKeywordFormula, formulaMode: "auto" as const };
    return { ...ipc, formula: reportFeatureFormula(ipc) };
  }
  const manual = route.searchMode === "ipc" ? route.savedKeywordFormula : route.formulaMode === "manual" ? route.formula : undefined;
  if (!manual) {
    const auto = { ...next, formulaMode: "auto" as const };
    return { ...auto, formula: reportFeatureFormula(auto) };
  }
  const { tree } = readReportFormula(manual, reportKeywordLimit(route));
  function withoutIpc(node: PatentFormulaNode): PatentFormulaNode | null {
    if (node.type === "term") return node.field === "IPC" ? null : node;
    if (node.type === "not") { const child = withoutIpc(node.child); return child ? { type: "not", child } : null; }
    const left = withoutIpc(node.left), right = withoutIpc(node.right);
    return left && right ? { ...node, left, right } : left || right;
  }
  const keywords = withoutIpc(tree);
  if (!keywords) throw new Error("请至少保留一个关键词");
  const formula = renderReportTree(keywords) + (searchMode === "keywords_ipc" && route.ipcCodes.length ? ` AND (${route.ipcCodes.join(" OR ")})` : "");
  return { ...next, formulaMode: "manual", savedKeywordFormula: undefined, formula };
}

type FeatureRoute = RetrievalPlan["routes"][number];
type FormulaTerm = Extract<PatentFormulaNode, { type: "term" }>;

/** 记录第一次编辑前的条件，后续修改、暂存和返回上一步都沿用同一份。 */
export function rememberReportTerms(route: FeatureRoute, next: FeatureRoute): FeatureRoute {
  const { keywords, keywordStatus, ipcCodes, ipcCandidates, searchMode, formulaMode, formula, savedKeywordFormula } = route;
  return {
    ...next,
    initialTerms: route.initialTerms ?? {
      keywords, keywordStatus, keywordGroups: reportKeywordGroups(route), ipcCodes, ipcCandidates,
      searchMode, formulaMode, formula, savedKeywordFormula,
    },
  };
}

export function resetReportTerms(route: FeatureRoute): FeatureRoute {
  const initial = route.initialTerms;
  if (!initial) return route;
  // 经过 JSON 保存的可选字段可能缺失，必须清除本次编辑产生的手动式和分组。
  const restored: FeatureRoute = {
    ...route, initialTerms: undefined, keywords: initial.keywords, keywordGroups: initial.keywordGroups,
    keywordStatus: initial.keywordStatus, ipcCodes: initial.ipcCodes, ipcCandidates: initial.ipcCandidates,
    searchMode: initial.searchMode, formulaMode: initial.formulaMode, formula: initial.formula,
    savedKeywordFormula: initial.savedKeywordFormula, keywordQuery: undefined, queryStatus: "pending_validation",
  };
  return { ...restored, formula: reportFeatureFormula(restored) };
}

/** 每个新增正向词独立推荐。手动式中只出现在 NOT 下的词不触发请求。 */
export function addedReportKeywords(route: FeatureRoute): string[] {
  if (!route.initialTerms || reportSearchMode(route) === "ipc") return [];
  const original = new Set(route.initialTerms.keywords.map(word => word.toLowerCase()));
  const additions = route.keywords.filter(word => !original.has(word.toLowerCase()));
  if (!additions.length || route.formulaMode !== "manual") return additions;
  if (!route.formula) return [];
  const positive = new Set<string>();
  try {
    const { tree } = readReportFormula(route.formula, reportKeywordLimit(route), true);
    renderReportTree(tree, (node, text, negative) => {
      if (!negative && node.field !== "IPC") positive.add(node.value.toLowerCase());
      return text;
    });
  } catch { return []; }
  return additions.filter(word => positive.has(word.toLowerCase()));
}

// 手动式按语法树替换完整词项，避免改动同名子串或丢失 NOT、括号和分类号。
function renderReportTree(
  node: PatentFormulaNode,
  edit?: (term: FormulaTerm, text: string, negative: boolean) => string,
  negative = false,
): string {
  if (node.type === "term") {
    const text = node.field === "IPC" ? normalizeIpc(node.value) : `"${node.value}"`;
    return edit ? edit(node, text, negative) : text;
  }
  if (node.type === "not") {
    const child = renderReportTree(node.child, edit, !negative);
    return child && `(NOT ${child})`;
  }
  const left = renderReportTree(node.left, edit, negative);
  const right = renderReportTree(node.right, edit, negative);
  if (!left || !right) return left || right;
  return `(${left} ${node.type === "and" ? "AND" : "OR"} ${right})`;
}

export function removeReportTerm(route: FeatureRoute, kind: "keyword" | "ipc", value: string): FeatureRoute {
  return removeReportTerms(route, kind === "ipc" ? { ipcCodes: [value] } : { keywords: [value] });
}

/** 一次裁剪全部选中的词项，避免分步删除改变中间检索模式或手动式中的布尔关系。 */
export function removeReportTerms(route: FeatureRoute, selection: { keywords?: string[]; ipcCodes?: string[] }): FeatureRoute {
  const words = new Set(selection.keywords?.map(word => word.toLowerCase()));
  const codes = new Set(selection.ipcCodes?.map(normalizeIpc));
  const keywords = route.keywords.filter(word => !words.has(word.toLowerCase()));
  const ipcCodes = route.ipcCodes.filter(code => !codes.has(normalizeIpc(code)));
  if (keywords.length === route.keywords.length && ipcCodes.length === route.ipcCodes.length) return route;
  const mode = reportSearchMode(route);
  const searchMode = !ipcCodes.length ? "keywords" : !keywords.length ? "ipc" : mode;
  const prune = (formula: string) => {
    const { tree } = readReportFormula(formula, reportKeywordLimit(route), true);
    return renderReportTree(tree, (node, text) => {
      const removed = node.field === "IPC" ? codes.has(normalizeIpc(node.value)) : words.has(node.value.toLowerCase());
      return removed ? "" : text;
    });
  };
  const saved = words.size && route.savedKeywordFormula
    ? prune(route.savedKeywordFormula) || undefined : route.savedKeywordFormula;
  const next: FeatureRoute = {
    ...route, keywords, ipcCodes, searchMode,
    keywordGroups: normalizeKeywordGroups(keywords, reportKeywordGroups(route)),
    keywordQuery: undefined, keywordStatus: keywords.length ? route.keywordStatus : "needs_confirmation",
    ipcCandidates: route.ipcCandidates?.filter(item => !codes.has(normalizeIpc(item.code))),
    savedKeywordFormula: searchMode === "ipc" ? saved : undefined,
    formulaMode: "auto", queryStatus: "pending_validation",
  };
  const manual = mode === "ipc" && searchMode === "keywords" ? saved
    : route.formulaMode === "manual" && route.formula ? prune(route.formula) : undefined;
  if (manual) return { ...next, formulaMode: "manual", formula: manual };
  return { ...next, formula: reportFeatureFormula(next) };
}

export function addReportKeywords(route: FeatureRoute, input: string): FeatureRoute {
  const parsed = keywordInputSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const existing = new Set(route.keywords.map(word => word.toLowerCase()));
  const additions = parsed.data.filter(word => !existing.has(word.toLowerCase()));
  if (!additions.length) throw new Error("关键词已存在");
  const keywords = [...route.keywords, ...additions];
  const limit = reportKeywordLimit(route);
  if (keywords.length > limit) throw new Error(`最多保留 ${limit} 个关键词`);
  const active = reportSearchMode(route) === "ipc" ? setReportSearchMode(route, "keywords_ipc") : route;
  const keywordGroups = normalizeKeywordGroups(keywords, reportKeywordGroups(active));
  if (active.formulaMode === "manual" && active.formula) {
    const terms = additions.map(word => JSON.stringify(word)).join(" AND ");
    return { ...applyReportFormula(active, `(${active.formula}) AND ${terms}`), keywordGroups };
  }
  const next: FeatureRoute = { ...active, keywords, keywordGroups,
    keywordQuery: undefined, keywordStatus: "ready", queryStatus: "pending_validation" };
  return { ...next, formula: reportFeatureFormula(next) };
}

export function addReportIpc(route: FeatureRoute, input: string): FeatureRoute {
  const existing = new Set(route.ipcCodes.map(normalizeIpc));
  const codes = [...new Set(input.normalize("NFKC").split(/[,，、;；\n]+/u).map(normalizeIpc).filter(Boolean))];
  if (!codes.length) throw new Error("请输入 IPC 分类号");
  const additions = codes.filter(code => !existing.has(code));
  if (!additions.length) throw new Error("IPC 分类号已存在");
  const ipcCodes = [...existing, ...additions];
  if (ipcCodes.length > 10) throw new Error("每条检索式最多保留 10 个 IPC 分类号");
  const clause = buildIpcFormula(additions);
  const mode = reportSearchMode(route);
  if (route.formulaMode === "manual" && route.formula && mode !== "keywords") {
    const { tree } = readReportFormula(route.formula, reportKeywordLimit(route), true);
    let inserted = false;
    const formula = renderReportTree(tree, (node, text, negative) => {
      if (inserted || negative || node.field !== "IPC") return text;
      inserted = true;
      return `(${text} OR ${additions.join(" OR ")})`;
    });
    // 添加分类号不会改变关键词组。保留分组后，已选拓展词仍能从原组取消。
    const updated = applyReportFormula(route, inserted ? formula : `(${route.formula}) AND ${clause}`);
    return { ...updated, keywordGroups: reportKeywordGroups(route), ipcCandidates: route.ipcCandidates };
  }
  return setReportSearchMode({ ...route, ipcCodes }, mode === "ipc" || !route.keywords.length ? "ipc" : "keywords_ipc");
}

export function toggleReportExpansion(route: FeatureRoute, source: string, term: string): FeatureRoute {
  const active = reportSearchMode(route) === "ipc" ? setReportSearchMode(route, "keywords_ipc") : route;
  const groups = normalizeKeywordGroups(active.keywords, reportKeywordGroups(active));
  const group = groups.find(item => item.keywords.includes(source));
  if (!group || term === source || /["*\r\n]/u.test(term) || !term.trim()) throw new Error("请核对拓展词");
  const selected = group.keywords.includes(term);
  if (!selected && active.keywords.some(word => word.toLowerCase() === term.toLowerCase())) throw new Error("关键词已存在");
  const keywords = selected ? active.keywords.filter(word => word !== term) : [...active.keywords, term];
  if (keywords.length > reportKeywordLimit(active)) throw new Error(`最多保留 ${reportKeywordLimit(active)} 个关键词`);
  if (!selected) {
    group.keywords.push(term);
    group.operator = "OR";
  }
  const next = { ...active, keywords, keywordGroups: normalizeKeywordGroups(keywords, groups),
    keywordQuery: undefined, queryStatus: "pending_validation" as const };
  if (active.formulaMode === "manual" && active.formula) {
    const { tree } = readReportFormula(active.formula, reportKeywordLimit(active));
    const formula = renderReportTree(tree, (node, text) => {
      if (node.field === "IPC") return text;
      if (selected && node.value === term) return "";
      if (!selected && node.value === source) return `(${text} OR "${term}")`;
      return text;
    });
    readReportFormula(formula, reportKeywordLimit(active));
    return { ...next, formula };
  }
  return { ...next, formula: reportFeatureFormula(next) };
}

/** 手动表达式中的普通词查询全文，分类号查询IPC；不额外追加原词表的AND条件。 */
export function reportFormulaQuery(formula: string): Json {
  const { tree } = readReportFormula(formula, MAX_FORMULA_KEYWORDS, true);
  function query(node: PatentFormulaNode): Json {
    if (node.type === "term") return node.field === "IPC" ? { prefix: { ipc_codes: normalizeIpc(node.value) } }
      : { multi_match: { query: node.value, fields: keywordFields("all"), type: "phrase" } };
    if (node.type === "not") return { bool: { must_not: [query(node.child)] } };
    return node.type === "and" ? { bool: { must: [query(node.left), query(node.right)] } }
      : { bool: { should: [query(node.left), query(node.right)], minimum_should_match: 1 } };
  }
  return query(tree);
}
