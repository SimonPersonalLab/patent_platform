import { formulaTypes, unionFormula, type FormulaSet, type FormulaType } from "@/modules/patent-search/domain/formula-set";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildIpcFormula, KEYWORD_INPUT_ROUTE_ID, MAX_FORMULA_KEYWORDS, normalizeKeywordGroups, type KeywordRelationGroup } from "@/modules/patent-search/domain/formula-builder";
import { parsePatentFormula, type PatentFormulaNode } from "@/modules/patent-search/domain/formula";
import { simplifyPatentFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { formulaToQuery, normalizeIpc } from "@/modules/patent-search/domain/query";
import { formulaScopes, isTextField, scopedTerm, scopeFor, updateFormulaScopes, type KeywordScope } from "@/modules/patent-search/domain/keyword-scopes";
import type { Json } from "@/modules/patent-search/contracts/opensearch";
import { keywordInputSchema } from "./keyword-input";

export type ReportSearchMode = FormulaType;

type ReportRoute = { searchModes?: ReportSearchMode[]; inactiveKeywords?: string[]; groupConnector?: "OR" | "AND"; ipcPolicy?: "prefer" | "strict"; id?: string; purpose?: string; searchMode?: ReportSearchMode; savedKeywordFormula?: string; formulaMode?: "auto" | "manual"; formula?: string; keywords?: string[]; keywordScopes?: KeywordScope[]; ipcCodes?: string[]; keywordGroups?: KeywordRelationGroup[]; keywordQuery?: { groups?: KeywordRelationGroup[] } };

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

export const reportIpcCodes = (route: ReportRoute) => reportSearchMode(route) === "keywords" || preferredFeatureIpc(route) ? [] : route.ipcCodes || [];

/** 优先使用编辑器中的分组（含手动清空），兼容旧记录只在已确认查询中保存分组的情况。 */
export const reportKeywordGroups = (route: ReportRoute) => route.keywordGroups ?? route.keywordQuery?.groups;

/** 普通报告以保存的检索式为准，兼容带 IPC/CPC 字段的历史检索式。 */
export function searchFormulaClassificationCodes(formula: string, positiveIpcOnly = false): string[] {
  let tree: PatentFormulaNode;
  try { tree = parsePatentFormula(formula); }
  catch { return []; }
  const codes = new Set<string>();
  function visit(node: PatentFormulaNode) {
    if (node.type === "term") {
      if (node.field === "IPC" || (!positiveIpcOnly && node.field === "CPC")) codes.add(normalizeIpc(node.value));
    } else if (node.type === "not") {
      if (!positiveIpcOnly) visit(node.child);
    } else {
      visit(node.left);
      visit(node.right);
    }
  }
  visit(tree);
  return [...codes];
}

/** 全文保留原有简式，指定范围的词在展示、复制和执行时使用相同的字段语法。 */
export function buildReportKeywordFormula(keywords: string[], ipcCodes: string[] = [], groups: KeywordRelationGroup[] = [], scopes?: KeywordScope[], connector: "AND" | "OR" = "AND") {
  const normalized = normalizeKeywordGroups(keywords, groups);
  if (!normalized.length) throw new Error("请至少保留一个关键词");
  const term = (word: string) => {
    return scopedTerm(word.replace(/"/g, "").replace(/\s+/g, " ").trim(), scopeFor(scopes, word));
  };
  const text = normalized.map(group => group.keywords.length > 1 ? `(${group.keywords.map(term).join(" OR ")})` : term(group.keywords[0])).join(" " + connector + " ");
  const codes = [...new Set(ipcCodes.map(code => code.replace(/\s+/g, "")).filter(Boolean))];
  return `(${text})${codes.length ? ` AND (${codes.join(" OR ")})` : ""}`;
}

// 手写的 IPC 和纯分类检索始终按表达式执行。推荐分类可单独用于排序。
export function preferredFeatureIpc(route: ReportRoute) {
  if (route.searchModes || route.ipcPolicy !== "prefer" || reportSearchMode(route) !== "keywords_ipc") return;
  if (route.formulaMode === "manual" && searchFormulaClassificationCodes(route.formula || "").length) return;
  return route.ipcCodes?.length ? route.ipcCodes : undefined;
}

export function activeKeywords(route: ReportRoute) {
  return (route.keywords ?? []).filter(word => !route.inactiveKeywords?.includes(word));
}

export function reportFormulaSet(route: ReportRoute): FormulaSet | undefined {
  if (!route.searchModes || route.formulaMode === "manual") return;
  const words = activeKeywords(route);
  const keyword = route.searchModes.some(type => type !== "ipc") && words.length
    ? buildReportKeywordFormula(words, [], reportKeywordGroups(route), route.keywordScopes, route.groupConnector) : "";
  const ipcCodes = route.searchModes.some(type => type !== "keywords") ? route.ipcCodes ?? [] : [];
  return { keyword, ipcCodes, modes: route.searchModes };
}

export function availableModes(route: ReportRoute) {
  const words = activeKeywords(route).length;
  return formulaTypes.filter(type => (type === "ipc" || words) && (type === "keywords" || route.ipcCodes?.length));
}

// 仅在生成或编辑新检索式时补默认值。已保存的历史检索不重新解释。
export function configureModes(route: FeatureRoute, choices = route.searchModes): FeatureRoute {
  if (route.formulaMode === "manual") return route;
  const available = availableModes(route);
  if (!available.length) return { ...route, searchModes: undefined, formula: "" };
  const selected = available.filter(type => choices?.includes(type));
  const searchModes = selected.length ? selected : available;
  const next: FeatureRoute = {
    ...route, searchModes,
    // 保留旧单选字段用于摘要。包含独立关键词分支时，IPC 并非全局必选条件。
    searchMode: searchModes.includes("keywords") ? "keywords" : searchModes.length === 1 ? searchModes[0] : "keywords_ipc",
    ipcPolicy: "strict", keywordGroups: reportKeywordGroups(route), keywordQuery: undefined,
    inactiveKeywords: route.inactiveKeywords?.filter(word => route.keywords.includes(word)),
  };
  return { ...next, formula: reportFeatureFormula(next) };
}

export function withFormulaDefaults(plan: RetrievalPlan): RetrievalPlan {
  return { ...plan, routes: plan.routes.map(route =>
    route.searchModes || route.formulaMode === "manual" || !availableModes(route).length ? route : configureModes(route)) };
}

/** 按当前关键词重建，历史报告打开后也立即使用简式。 */
export function reportFeatureFormula(route: ReportRoute) {
  if (route.formulaMode === "manual") return route.formula || "";
  const set = reportFormulaSet(route);
  if (set) return unionFormula(set);
  if (route.searchMode === "ipc") return buildIpcFormula(route.ipcCodes || []);
  return route.keywords?.length ? buildReportKeywordFormula(route.keywords, reportIpcCodes(route), reportKeywordGroups(route), route.keywordScopes) : "";
}

export function hasScopedKeywords(route: ReportRoute) {
  if (route.searchMode === "ipc") return false;
  if (route.formulaMode === "manual")
    return /\b(?:TI|AB|CL|DESC|TIAB(?:-DWPI)?)\s*=/i.test((route.formula || "").replace(/"[^"]*"/g, ""));
  return !!route.keywordScopes?.length;
}

export function setReportKeywordScopes(route: FeatureRoute, rows: KeywordScope[]): FeatureRoute {
  if (reportSearchMode(route) === "ipc") return route;
  const scopes = route.keywords.map(keyword => ({ keyword, fields: scopeFor(rows, keyword) })).filter(row => row.fields.length);
  const next: FeatureRoute = { ...route, keywordGroups: reportKeywordGroups(route), keywordScopes: scopes.length ? scopes : undefined,
    keywordQuery: undefined, queryStatus: "pending_validation" };
  next.formula = route.formulaMode === "manual"
    ? updateFormulaScopes(route.formula || "", scopes) : reportFeatureFormula(next);
  readReportFormula(next.formula, reportKeywordLimit(next), true);
  return next;
}

/** 单独保留各条原式供核对，化简不修改用于命中归因的检索路线。 */
export function originalPlanFormula(plan: { routes: ReportRoute[] }, connector: "OR" | "AND" = "OR") {
  return plan.routes.map(reportFeatureFormula).filter(Boolean)
    .map(formula => `(${formula})`).join(` ${connector} `);
}

export function featurePlanFormula(plan: { routes: ReportRoute[] }, connector: "OR" | "AND" = "OR") {
  return simplifyPatentFormula(originalPlanFormula(plan, connector));
}

/** 简式中的关键词（含排除词）与分类号分别回写；布尔树保留完整括号和NOT含义。 */
export function readReportFormula(formula: string, keywordLimit = MAX_FEATURE_KEYWORDS, allowIpcOnly = false) {
  const tree = parsePatentFormula(formula, "FULL");
  const keywords: string[] = [], ipcCodes: string[] = [];
  function visit(node: PatentFormulaNode) {
    if (node.type === "term") {
      if (node.field !== "IPC" && !isTextField(node.field)) throw new Error("检索字段仅支持 TI、AB、TIAB、CL、DESC 和 IPC。");
      if (node.field !== "IPC" && node.value.includes("*")) throw new Error("关键词不支持星号通配符。");
      const list = node.field === "IPC" ? ipcCodes : keywords;
      const value = node.field === "IPC" ? normalizeIpc(node.value) : node.value.trim();
      if (node.field === "IPC") buildIpcFormula([value]);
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
  if (route.searchModes) route = { ...route, searchModes: undefined, inactiveKeywords: undefined, searchMode: "keywords" };
  const { keywords, ipcCodes, tree } = readReportFormula(formula, reportKeywordLimit(route), true);
  if (!keywords.length) {
    return { ...route, formula: formula.trim(), formulaMode: "manual" as const, searchMode: "ipc" as const,
      ipcCodes, ipcCandidates: undefined, keywordQuery: undefined, queryStatus: "pending_validation" as const };
  }
  const preferred = !ipcCodes.length && preferredFeatureIpc(route);
  const candidates = preferred || (!ipcCodes.length && route.searchMode === "keywords" ? route.ipcCodes : ipcCodes);
  const scopes = formulaScopes(tree).filter(row => row.fields.length);
  return { ...route, keywords, savedKeywordFormula: undefined, ipcCodes: candidates, formula: formula.trim(), formulaMode: "manual" as const,
    keywordScopes: scopes.length ? scopes : undefined,
    ipcPolicy: ipcCodes.length ? "strict" as const : route.ipcPolicy,
    searchMode: ipcCodes.length || preferred ? "keywords_ipc" as const : "keywords" as const,
    keywordGroups: undefined, keywordQuery: undefined, ipcCandidates: undefined, keywordCandidates: undefined,
    keywordStatus: "ready" as const, queryStatus: "pending_validation" as const };
}

/** 切换方式时保留手动布尔逻辑；IPC候选不因停用而删除。 */
export function setReportSearchMode<T extends ReportRoute & { keywords: string[]; ipcCodes: string[] }>(route: T, searchMode: ReportSearchMode): T {
  const next = { ...route, searchModes: undefined, searchMode, keywordGroups: reportKeywordGroups(route), keywordQuery: undefined, queryStatus: "pending_validation" as const };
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
  const formula = renderReportTree(keywords) + (searchMode === "keywords_ipc" && route.ipcPolicy !== "prefer" && route.ipcCodes.length ? ` AND (${route.ipcCodes.join(" OR ")})` : "");
  return { ...next, formulaMode: "manual", savedKeywordFormula: undefined, formula };
}

type FeatureRoute = RetrievalPlan["routes"][number];
type FormulaTerm = Extract<PatentFormulaNode, { type: "term" }>;

/** 记录第一次编辑前的条件，后续修改、暂存和返回上一步都沿用同一份。 */
export function rememberReportTerms(route: FeatureRoute, next: FeatureRoute): FeatureRoute {
  const { keywords, keywordStatus, ipcCodes, ipcCandidates, searchMode, formulaMode, formula, savedKeywordFormula } = route;
  const updated = {
    ...next,
    initialTerms: route.initialTerms ?? {
      keywords, keywordStatus, keywordGroups: reportKeywordGroups(route), keywordScopes: route.keywordScopes, ipcCodes, ipcCandidates, inactiveIpc: route.inactiveIpc, ipcPolicy: route.ipcPolicy,
      searchMode, formulaMode, formula, savedKeywordFormula, searchModes: route.searchModes,
      inactiveKeywords: route.inactiveKeywords, groupConnector: route.groupConnector,
    },
  };
  if (updated.ipcSuggestions) {
    const current = new Set(addedReportKeywords(updated));
    updated.ipcSuggestions = updated.ipcSuggestions.filter(item => current.has(item.keyword));
  }
  return updated;
}

export function resetReportTerms(route: FeatureRoute): FeatureRoute {
  const initial = route.initialTerms;
  if (!initial) return route;
  // 经过 JSON 保存的可选字段可能缺失，必须清除本次编辑产生的手动式和分组。
  const restored: FeatureRoute = {
    ...route, initialTerms: undefined, ipcSuggestions: undefined, keywords: initial.keywords, keywordGroups: initial.keywordGroups, keywordScopes: initial.keywordScopes,
    keywordStatus: initial.keywordStatus, ipcCodes: initial.ipcCodes, ipcCandidates: initial.ipcCandidates, inactiveIpc: initial.inactiveIpc, ipcPolicy: initial.ipcPolicy,
    searchModes: initial.searchModes, inactiveKeywords: initial.inactiveKeywords, groupConnector: initial.groupConnector,
    searchMode: initial.searchMode, formulaMode: initial.formulaMode, formula: initial.formula,
    savedKeywordFormula: initial.savedKeywordFormula, keywordQuery: undefined, queryStatus: "pending_validation",
  };
  return { ...restored, formula: reportFeatureFormula(restored) };
}

/** 每个新增正向词独立推荐。手动式中只出现在 NOT 下的词不触发请求。 */
export function addedReportKeywords(route: FeatureRoute): string[] {
  if (!route.initialTerms || (!route.searchModes && reportSearchMode(route) === "ipc")) return [];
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
    const text = node.field === "IPC" ? normalizeIpc(node.value)
      : (node.field === "FULL" ? "" : node.field + "=") + scopedTerm(node.value, []);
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

/** 列表只展示关键词关系。实际执行和弹窗预览始终使用含字段与分类号的原式。 */
export function keywordOnlyFormula(route: FeatureRoute) {
  if (reportSearchMode(route) === "ipc") return "";
  if (route.formulaMode !== "manual") {
    const words = activeKeywords(route);
    return words.length ? buildReportKeywordFormula(words, [], reportKeywordGroups(route), undefined, route.groupConnector) : "";
  }
  try {
    const tree = parsePatentFormula(route.formula || "", "FULL");
    return simplifyPatentFormula(renderReportTree(tree, term =>
      term.field === "IPC" ? "" : scopedTerm(term.value, [])));
  } catch { return ""; }
}

export function renameReportTerm(route: FeatureRoute, kind: "keyword" | "ipc", old: string, value: string): FeatureRoute {
  const ipc = kind === "ipc";
  const parsed = ipc ? undefined : keywordInputSchema.safeParse(value);
  if (parsed && !parsed.success) throw new Error(parsed.error.issues[0].message);
  if (parsed && parsed.data.length !== 1) throw new Error("请填写一个关键词");
  const replacement = parsed ? parsed.data[0] : normalizeIpc(value);
  if (ipc && !buildIpcFormula([replacement])) throw new Error("请输入 IPC 分类号");
  if (replacement === old) return route;
  const options = ipc ? featureIpcOptions(route) : route.keywords;
  if (options.some(term => term !== old && term.toLowerCase() === replacement.toLowerCase()))
    throw new Error(ipc ? "IPC 分类号已存在" : "关键词已存在");
  const rename = (term: string) => term.toLowerCase() === old.toLowerCase() ? replacement : term;
  const update = (formula: string) => renderReportTree(parsePatentFormula(formula, "FULL"), (node, text) => {
    if ((node.field === "IPC") !== ipc || rename(node.value) === node.value) return text;
    return ipc ? replacement : (node.field === "FULL" ? "" : node.field + "=") + scopedTerm(replacement, []);
  });
  const suggestionOnly = ipc && !route.ipcCodes.includes(old) && !route.inactiveIpc?.includes(old);
  if (suggestionOnly && (route.inactiveIpc?.length ?? 0) >= 10) throw new Error("请先移除不需要的备用分类号");
  const next: FeatureRoute = {
    ...route, keywordQuery: undefined, queryStatus: "pending_validation",
    keywordGroups: reportKeywordGroups(route)?.map(group => ipc ? group : { ...group, keywords: group.keywords.map(rename) }),
    ...(ipc ? {
      ipcCodes: route.ipcCodes.map(rename),
      inactiveIpc: suggestionOnly ? [...(route.inactiveIpc ?? []), replacement] : route.inactiveIpc?.map(rename),
      ipcSuggestions: withoutSuggestedCodes(route, new Set([normalizeIpc(old)])),
      ipcCandidates: route.ipcCandidates?.filter(item => item.code !== old),
    } : {
      keywords: route.keywords.map(rename),
      keywordScopes: route.keywordScopes?.map(row => ({ ...row, keyword: rename(row.keyword) })),
      savedKeywordFormula: route.savedKeywordFormula && update(route.savedKeywordFormula),
    }),
  };
  next.formula = route.formulaMode === "manual" && route.formula ? update(route.formula) : reportFeatureFormula(next);
  if (next.formula) readReportFormula(next.formula, reportKeywordLimit(next), true);
  return next;
}

function withoutSuggestedCodes(route: FeatureRoute, removed: Set<string>) {
  if (!removed.size || !route.ipcSuggestions?.some(item => item.codes.some(code => removed.has(normalizeIpc(code)))))
    return route.ipcSuggestions;
  return route.ipcSuggestions.map(item => ({ ...item, codes: item.codes.filter(code => !removed.has(normalizeIpc(code))) }));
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
  const inactiveIpc = route.inactiveIpc?.filter(code => !codes.has(normalizeIpc(code)));
  const ipcSuggestions = withoutSuggestedCodes(route, codes);
  if (keywords.length === route.keywords.length && ipcCodes.length === route.ipcCodes.length)
    return inactiveIpc?.length === route.inactiveIpc?.length && ipcSuggestions === route.ipcSuggestions
      ? route : { ...route, inactiveIpc, ipcSuggestions };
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
    ...route, keywords, ipcCodes, inactiveIpc, ipcSuggestions, searchMode,
    keywordScopes: route.keywordScopes?.filter(row => !words.has(row.keyword.toLowerCase())),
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

export function addReportKeywords(route: FeatureRoute, input: string, source?: string): FeatureRoute {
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
  const fields = source ? scopeFor(active.keywordScopes, source) : [];
  if (active.formulaMode === "manual" && active.formula) {
    const terms = additions.map(word => scopedTerm(word, fields)).join(" AND ");
    return { ...applyReportFormula(active, `(${active.formula}) AND ${terms}`), keywordGroups };
  }
  const next: FeatureRoute = { ...active, keywords, keywordGroups,
    keywordScopes: fields.length ? [...(active.keywordScopes || []), ...additions.map(keyword => ({ keyword, fields }))] : active.keywordScopes,
    keywordQuery: undefined, keywordStatus: "ready", queryStatus: "pending_validation" };
  return { ...next, formula: reportFeatureFormula(next) };
}

/** 推荐项保留在编辑器，只有勾选的范围才写入两个检索通道。 */
export function setFeatureIpcPolicy(route: FeatureRoute, policy: "strict" | "prefer"): FeatureRoute {
  if (route.searchMode === "ipc" || (route.formulaMode === "manual" && searchFormulaClassificationCodes(route.formula || "").length))
    throw new Error("检索式中手写的 IPC 始终严格限定");
  const next = { ...route, ipcPolicy: policy, keywordQuery: undefined, queryStatus: "pending_validation" as const };
  if (route.formulaMode === "manual" && preferredFeatureIpc(route) && policy === "strict")
    return { ...next, formula: "(" + route.formula + ") AND " + buildIpcFormula(route.ipcCodes) };
  return { ...next, formula: reportFeatureFormula(next) };
}

/** 编辑器的展示顺序独立于已选范围。新分类号追加到尾部，已删除的项不再显示。 */
export function featureIpcOptions(route: FeatureRoute, order?: readonly string[]) {
  const initial = route.initialTerms ?? route;
  const suggestions = new Set(route.ipcSuggestions?.flatMap(item => item.codes));
  const previous = order ?? [...initial.ipcCodes, ...(initial.inactiveIpc ?? [])];
  const manual = [...route.ipcCodes, ...(route.inactiveIpc ?? [])].filter(code => !suggestions.has(code));
  const current = new Set([...manual, ...suggestions]);
  const retained = previous.filter(code => current.delete(code));
  return [...retained, ...current];
}

export function selectFeatureIpc(route: FeatureRoute, input: string, checked: boolean): FeatureRoute {
  const candidates = new Set([...(route.inactiveIpc ?? []), ...route.ipcCodes]);
  const current = reportSearchMode(route) === "keywords" ? { ...route, ipcCodes: [] } : route;
  const next = checked ? addReportIpc(current, input) : removeReportTerm(current, "ipc", input);
  // 取消勾选保留候选，只有明确移除才从推荐中删除。候选不占用原有备用分类号的名额。
  const inactiveIpc = [...candidates].filter(code => !next.ipcCodes.includes(code) &&
    (!route.ipcSuggestions?.some(item => item.codes.includes(code)) ||
      route.initialTerms?.ipcCodes.includes(code) || route.initialTerms?.inactiveIpc?.includes(code))).slice(0, 10);
  return { ...next, inactiveIpc, ipcSuggestions: route.ipcSuggestions };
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
  if (preferredFeatureIpc(route)) return { ...route, ipcCodes, keywordQuery: undefined, queryStatus: "pending_validation" };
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
  const fields = scopeFor(active.keywordScopes, source);
  const scopes = (active.keywordScopes || []).filter(row => row.keyword !== term);
  if (!selected && fields.length) scopes.push({ keyword: term, fields });
  const next = { ...active, keywords, keywordScopes: scopes.length ? scopes : undefined, keywordGroups: normalizeKeywordGroups(keywords, groups),
    keywordQuery: undefined, queryStatus: "pending_validation" as const };
  if (active.formulaMode === "manual" && active.formula) {
    const { tree } = readReportFormula(active.formula, reportKeywordLimit(active));
    const formula = renderReportTree(tree, (node, text) => {
      if (node.field === "IPC") return text;
      if (selected && node.value === term) return "";
      if (!selected && node.value === source) {
        const prefix = node.field === "FULL" ? "" : node.field + "=";
        return `(${text} OR ${prefix}${scopedTerm(term, [])})`;
      }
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
  return formulaToQuery(tree);
}
