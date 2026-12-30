import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { activeKeywords, hasScopedKeywords, reportIpcCodes, reportKeywordGroups } from "../../../domain/report-keyword-formula";

type Route = RetrievalPlan["routes"][number];

/** 只核验格式；分类表层级与版本有效性需要权威分类数据支持。 */
export function normalizeIpcCandidate(value: string): string | null {
  const code = value.replace(/\s+/g, "").toUpperCase();
  return /^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/.test(code) ? code : null;
}

/** 由程序生成受限的结构化配置；不执行模型生成的查询语句。 */
export function buildFeatureQuery(route: Route, confirmed = false): Route {
  const ipcCodes = [...new Set(route.ipcCodes.map(normalizeIpcCandidate).filter((code): code is string => !!code))];
  if (ipcCodes.length !== new Set(route.ipcCodes.map(code => code.replace(/\s+/g, "").toUpperCase())).size)
    throw new Error(`${route.featureId || route.id} 的 IPC 分类号格式无效，请核对。`);
  const words = activeKeywords(route);
  // 多选时 keywordQuery 仅描述可独立执行的关键词分支。完整范围由检索式和类型共同确定。
  const simple = route.formulaMode !== "manual" && !hasScopedKeywords(route) && route.groupConnector !== "OR"
    && (route.searchModes ? route.searchModes.includes("keywords") : route.searchMode !== "ipc");
  const prior = new Map((route.ipcCandidates || []).map(item => [item.code, item.validationStatus]));
  return {
    ...route, ipcCodes, keywordMatch: "all",
    ipcCandidates: ipcCodes.map(code => ({ code, validationStatus: prior.get(code) || "USER_ENTERED_UNVERIFIED" })),
    keywordQuery: simple ? {
      fields: ["title", "abstract", "claims", "description"], terms: words,
      groups: normalizeKeywordGroups(words, reportKeywordGroups(route)), operator: "all",
      ipcCodes: route.searchModes ? [] : reportIpcCodes({ ...route, ipcCodes }),
    } : undefined,
    queryStatus: confirmed ? "confirmed" : "pending_validation",
  };
}
