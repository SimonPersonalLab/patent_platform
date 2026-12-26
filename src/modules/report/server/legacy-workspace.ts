import { z } from "zod";
import type { ConversationRecord } from "../../conversations/server/service";
import { parsedDisclosureSchema } from "../../disclosure/contracts/parsed";
import { retrievalPlanSchema } from "../../patent-search/contracts/retrieval";
import { featureHistoryFields } from "../../patent-search/domain/feature-history";
import { sharedSearch } from "../../patent-search/domain/search-units";
import { explorationSchema, explorationSnapshotSchema, passageSchema } from "../../patent-search/contracts/exploration";
import { formulaLabelsSchema, searchStrategyFieldsSchema } from "../../patent-search/contracts/agent";
import { parsePatentNumber } from "../../patents/domain/patent-number";
import { reportPatentSchema, type ReportWorkflowContext } from "../contracts";
import type { ReportTaskRecord } from "./task-service";
import { explorationSources, featureStrategy, featureResultSources, filterResultSources, resultFilterSchema, strategyResultSources } from "../domain/result-sources";

const formulaSnapshot = z.object({
  formula: z.string().min(1).nullable(), keywords: z.array(z.string()),
  ipcList: z.array(z.object({ code: z.string(), name: z.string() })).default([]),
  keywordGroups: z.array(z.object({ keywords: z.array(z.string()), operator: z.enum(["AND", "OR"]) })).optional(),
  exploration: explorationSnapshotSchema.optional(),
  featureSearch: z.object({
    connector: z.enum(["OR", "AND"]).optional(),
    disclosure: parsedDisclosureSchema.optional(), retrievalPlan: retrievalPlanSchema.optional(),
    resultFilter: resultFilterSchema.optional(),
  }).optional(),
  confirmed: z.boolean().optional(), total: z.number().optional(), offset: z.number().optional(),
  results: z.array(z.object({
    id: z.string(), title: z.string(), publicationNumber: z.string(), applicant: z.string().default(""),
    publicationDate: z.string().default(""), abstract: z.string().default(""),
    retrievalRouteIds: z.array(z.string()).optional(),
    passage: passageSchema.optional(),
  })).default([]),
});
const searchSnapshot = z.object({
  strategy: searchStrategyFieldsSchema.extend({
    formula: z.string().optional(), formulaLabels: formulaLabelsSchema.optional(), exploration: explorationSchema.optional(),
  }).strip(),
  exploration: explorationSnapshotSchema.optional(),
  total: z.number().optional(), limit: z.number().positive().optional(), offset: z.number().optional(),
  items: z.array(reportPatentSchema),
});

type LegacyConversation = Pick<ConversationRecord, "id" | "type" | "resourceId" | "title" | "searchResults" | "createdAt" | "updatedAt">;

// 旧版独立检索只有会话快照，没有可 resume 的工作流。只做读取映射，不改写原记录。
export function legacyReportTask(row: LegacyConversation): (ReportTaskRecord & { legacy: true }) | null {
  const state: ReportWorkflowContext = {
    reportId: row.id, status: "active",
    disclosure: {
      inventionName: "", technicalField: "", technicalProblem: "", backgroundTechnology: "",
      technicalSolution: "", beneficialEffects: "", keyTechnicalFeatures: [], searchKeywords: [],
      ipcSuggestions: [], sourceTextLength: 0,
    },
  };
  if (row.type === "search_formula") {
    const parsed = formulaSnapshot.safeParse(row.searchResults);
    if (!parsed.success) return null;
    const data = parsed.data;
    state.disclosure = data.featureSearch?.disclosure ?? state.disclosure;
    state.retrievalPlan = data.featureSearch?.retrievalPlan;
    if (!data.formula && !state.retrievalPlan) return null;
    let fields;
    const scope = data.featureSearch?.resultFilter;
    const plan = state.retrievalPlan;
    let allowed: Set<string> | undefined;
    try {
      if (plan && data.exploration) {
        // 统一检索的筛选只改变显示的文献，保留原始计划、连接方式和完整来源。
        const connector = data.featureSearch?.connector;
        fields = featureHistoryFields(plan, data.ipcList, connector);
        state.manualSearch = featureStrategy(plan, connector, data.exploration.counts?.solution ? data.featureSearch?.disclosure?.technicalSolution : undefined);
      } else if (plan) {
        // 编辑器保留原计划，搜索条件对应当前快照实际查询的范围。
        allowed = new Set(filterResultSources(featureResultSources(plan), scope ?? {}).map(source => source.id));
        if (!allowed.size) return null;
        fields = featureHistoryFields({ ...plan, routes: plan.routes.filter(route => allowed!.has(route.id)) }, data.ipcList);
      } else fields = data;
    }
    catch { return null; }
    state.generatedFormula = fields.formula ?? undefined;
    state.ipcDescriptions = Object.fromEntries(fields.ipcList.map(item => [item.code, item.name]));
    state.strategy = {
      topic: (state.disclosure.inventionName || row.title).slice(0, 300), keywords: fields.keywords,
      ipcCodes: fields.ipcList.map(item => item.code), keywordGroups: fields.keywordGroups,
      keywordMatch: "all", sortBy: "relevance", limit: 20, explanation: "",
    };
    if (data.exploration && !plan && data.formula) {
      state.manualSearch = sharedSearch({ ...state.strategy, formula: data.formula, keywords: [], ipcCodes: [], keywordGroups: undefined });
    }
    if (data.results.length || data.confirmed || scope || data.exploration) {
      const manualSources = state.manualSearch ? new Set(explorationSources(state.manualSearch).map(source => source.id))
        : plan ? undefined : new Set(strategyResultSources({ formula: state.generatedFormula }).map(source => source.id));
      const items = data.results.map(item => {
        const number = parsePatentNumber(item.publicationNumber);
        // 手写检索式的分组已经是完整来源，只有特征路线需要补充检索通道。
        const retrievalRouteIds = manualSources
          ? item.retrievalRouteIds?.filter(id => manualSources.has(id))
          : item.retrievalRouteIds?.filter(id => allowed?.has(id)).map(id => id + ":keyword");
        return { ...item, retrievalRouteIds, docNumber: number?.digits ?? item.publicationNumber, kind: number?.kind ?? "",
          pubDate: item.publicationDate, ipcCodes: [] };
      });
      state.searchResult = { items, total: data.total ?? items.length, offset: data.offset ?? 0, limit: 20 };
    }
  } else if (row.type === "search") {
    const parsed = searchSnapshot.safeParse(row.searchResults);
    if (!parsed.success) return null;
    const { strategy, items, total, limit, offset } = parsed.data;
    const quote = (word: string) => JSON.stringify(word);
    const expression = strategy.keywordExpression || (strategy.keywordGroups?.length
      ? strategy.keywordGroups.map(group => "(" + group.keywords.map(quote).join(" " + group.operator + " ") + ")").join(" AND ")
      : strategy.keywords.map(quote).join(strategy.keywordMatch === "all" ? " AND " : " OR "));
    const ipc = strategy.ipcCodes.length ? "IPC=(" + strategy.ipcCodes.join(" OR ") + ")" : "";
    const terms = [expression && "(" + expression + ")", ipc].filter(Boolean).join(" AND ");
    const excluded = strategy.excludedKeywords?.length ? " AND NOT (" + strategy.excludedKeywords.map(quote).join(" OR ") + ")" : "";
    const formula = strategy.formula || terms + excluded;
    state.manualSearch = parsed.data.exploration ? sharedSearch(strategy) : { ...strategy, formula };
    state.generatedFormula = formula;
    state.searchResult = { items, total: total ?? items.length, offset: offset ?? 0, limit: limit ?? 10 };
  } else return null;
  const kind = state.searchResult ? "document-selection" : "strategy";
  return {
    legacy: true, id: row.id, conversationId: row.id, resourceId: row.resourceId,
    workflowRunId: "legacy-" + row.id, operationId: null, status: "awaiting_approval",
    currentStage: kind, state, errorMessage: null, createdAt: row.createdAt, updatedAt: row.updatedAt,
    pendingApproval: { reportId: row.id, kind, title: row.title, data: {} },
  };
}
