import { z } from "zod";
import type { ConversationRecord } from "../../conversations/server/service";
import { parsedDisclosureSchema } from "../../disclosure/contracts/parsed";
import { retrievalPlanSchema } from "../../patent-search/contracts/retrieval";
import { featureHistoryFields } from "../../patent-search/domain/feature-history";
import { searchStrategyFieldsSchema } from "../../patent-search/contracts/agent";
import { parsePatentNumber } from "../../patents/domain/patent-number";
import { reportPatentSchema, type ReportWorkflowContext } from "../contracts";
import type { ReportTaskRecord } from "./task-service";
import { featureResultSources, filterResultSources, resultFilterSchema } from "../domain/result-sources";

const formulaSnapshot = z.object({
  formula: z.string().min(1).nullable(), keywords: z.array(z.string()),
  ipcList: z.array(z.object({ code: z.string(), name: z.string() })).default([]),
  keywordGroups: z.array(z.object({ keywords: z.array(z.string()), operator: z.enum(["AND", "OR"]) })).optional(),
  featureSearch: z.object({
    disclosure: parsedDisclosureSchema.optional(), retrievalPlan: retrievalPlanSchema.optional(),
    resultFilter: resultFilterSchema.optional(),
  }).optional(),
  confirmed: z.boolean().optional(), total: z.number().optional(), offset: z.number().optional(),
  results: z.array(z.object({
    id: z.string(), title: z.string(), publicationNumber: z.string(), applicant: z.string().default(""),
    publicationDate: z.string().default(""), abstract: z.string().default(""),
    retrievalRouteIds: z.array(z.string()).optional(),
  })).default([]),
});
const searchSnapshot = z.object({
  strategy: searchStrategyFieldsSchema.extend({ formula: z.string().optional() }).strip(),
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
      if (plan) {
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
    if (data.results.length || data.confirmed || scope) {
      const items = data.results.map(item => {
        const number = parsePatentNumber(item.publicationNumber);
        const retrievalRouteIds = item.retrievalRouteIds?.filter(id => allowed?.has(id)).map(id => id + ":keyword");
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
    state.manualSearch = { ...strategy, formula };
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
