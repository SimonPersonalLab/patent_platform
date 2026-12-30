import { z } from "zod";
import { patentSearchStrategySchema } from "@/modules/patent-search/contracts/agent";
import { keywordInputRouteSchema, retrievalPlanSchema, type RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { KEYWORD_INPUT_ROUTE_ID, normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { recommendIPC } from "@/modules/patent-search/server/ipc/recommendation";
import { featureResultSources, formulaLabels } from "../domain/result-sources";
import { configureModes, applyReportFormula, featurePlanFormula, reportFeatureFormula } from "../domain/report-keyword-formula";
import { buildFeatureQuery, normalizeIpcCandidate } from "./services/feature-query-preparation/service";

// 复用逐特征编辑器。关键词只用于检索，不作为待评价的技术方案或比对证据。
function keywordSearch(topic: string, keywordPlan: RetrievalPlan) {
  const formula = featurePlanFormula(keywordPlan);
  const manualSearch = patentSearchStrategySchema.parse({
    topic, formula, formulaLabels: formulaLabels(formula, featureResultSources(keywordPlan)), keywords: [], searchScope: "all",
    sortBy: "relevance", limit: 50,
  });
  return { keywordPlan, manualSearch };
}

export async function prepareKeywordSearch(keywords: string[], signal: AbortSignal, recommend = recommendIPC) {
  const text = keywords.join("、");
  const suggestions = await recommend(text, 5, { signal });
  const ipcCodes = [...new Set(suggestions.map(item => normalizeIpcCandidate(item.code)).filter((code): code is string => !!code))];
  const keywordGroups = normalizeKeywordGroups(keywords);
  const route = buildFeatureQuery(configureModes({
    id: KEYWORD_INPUT_ROUTE_ID, featureId: "F1", purpose: "TOPIC", label: "输入关键词",
    keywords, keywordGroups, keywordMatch: "all", keywordStatus: "ready",
    ipcCodes, ipcCandidates: ipcCodes.map(code => ({ code, validationStatus: "FORMAT_VALID_VERSION_UNVERIFIED" })),
  }));
  return keywordSearch(text.slice(0, 300), retrievalPlanSchema.parse({
    mode: "feature-semantic", preparationStage: "queries", retrievalMethod: "keyword",
    features: [{ id: "F1", text, importance: "KEY", isInnovation: false, synonyms: [] }],
    routes: [route],
  }));
}

// 只执行用户在编辑器中确认的条件。保留原始词组供历史记录和返回修改使用。
export function confirmKeywordSearch(saved: RetrievalPlan, input: unknown) {
  const { strategy, retrievalPlan } = z.object({
    strategy: z.object({ topic: z.string().trim().min(1).max(300) }),
    retrievalPlan: z.object({ routes: z.array(keywordInputRouteSchema).length(1) }),
  }).parse(input);
  const [route] = retrievalPlan.routes;
  if ((route.searchMode !== "ipc" && !route.keywords.length) ||
      (route.searchMode && route.searchMode !== "keywords" && !route.ipcCodes.length)) {
    throw new Error("请核对关键词和 IPC 分类号");
  }
  const updated = route.formulaMode === "manual"
    ? applyReportFormula(route, route.formula || "")
    : { ...route, formula: reportFeatureFormula(route) };
  const confirmed = buildFeatureQuery({ ...updated, featureId: "F1" }, true);
  return keywordSearch(strategy.topic, { ...saved, routes: [confirmed] });
}
