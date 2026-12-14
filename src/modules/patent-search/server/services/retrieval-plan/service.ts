import { retrievalFeatureSchema, retrievalRouteSchema, retrievalPlanSchema, candidateScreeningSchema, retrievalRoundSchema, type RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
export * from "@/modules/patent-search/contracts/retrieval";
import { z } from "zod";
import type { ParsedDisclosure } from "@/modules/disclosure/server/services/disclosure-parse/service";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";

/** 仅丢弃明确不相关的文献，漏判或没有筛选结论的文献继续比对。 */
export function filterScreenedCandidates<T extends { id: string }>(
  items: T[],
  screening: Array<{ id: string; proceed: boolean }>,
): T[] {
  const rejected = new Set(screening.filter((item) => !item.proceed).map((item) => item.id));
  return items.filter((item) => !rejected.has(item.id));
}

/**
 * 向量库接入后的适配器契约。检索工作流只依赖此接口，不绑定具体向量数据库。
 */
export interface SemanticPatentRetriever<TPatent> {
  search(input: {
    query: string;
    ipcCodes: string[];
    limit: number;
  }): Promise<TPatent[]>;
}

function unique(items: string[]) {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

/**
 * 当前专利库只有题名、摘要和 IPC 的检索能力。语义路由会被保留，待向量索引接入后
 * 通过 SemanticPatentRetriever 执行。 同族、引用、日期资格和非专利文献不在本项目第一期范围内。
 */
export function buildRetrievalPlan(
  disclosure: ParsedDisclosure,
  strategy: SearchStrategy,
): RetrievalPlan {
  // 路由关键词仅复用已确认词表，标题、领域和完整特征原句不是检索词。
  const baseKeywords = unique(strategy.keywords).slice(0, 10);
  const suppliedFeatures = unique(disclosure.keyTechnicalFeatures);
  const rawFeatures = (suppliedFeatures.length ? suppliedFeatures : unique([
    disclosure.technicalSolution || disclosure.inventionName || disclosure.technicalField,
  ])).slice(0, 12);
  const features = rawFeatures.map((text, index) => ({
    id: `F${index + 1}`,
    text,
    importance: suppliedFeatures.length ? "CORE" : "KEY",
    isInnovation: suppliedFeatures.length > 0,
    synonyms: unique(
      strategy.keywords.filter(
        (keyword) => keyword !== text && text.includes(keyword),
      ),
    ).slice(0, 5),
  }));
  const featureKeywords = (text: string) => {
    const matched = baseKeywords.filter((keyword) => text.includes(keyword));
    return (matched.length ? matched : baseKeywords).slice(0, 4);
  };

  const routes = [
    {
      id: "topic",
      purpose: "TOPIC" as const,
      label: "技术主题与分类号召回",
      keywords: baseKeywords.slice(0, 5),
      keywordMatch: "any" as const,
      ipcCodes: strategy.ipcCodes,
    },
    ...features.slice(0, 4).map((feature) => ({
      id: `core-${feature.id}`,
      purpose: "CORE_FEATURE" as const,
      label: `核心特征：${feature.text.slice(0, 60)}`,
      keywords: featureKeywords(feature.text),
      keywordMatch: "any" as const,
      ipcCodes: strategy.ipcCodes,
    })),
    ...(features.length >= 2
      ? [
          {
            id: "relation",
            purpose: "TECHNICAL_RELATION" as const,
            label: "关键技术关系联合检索",
            keywords: unique(features.slice(0, 2).flatMap((feature) => featureKeywords(feature.text))).slice(0, 10),
            keywordMatch: "all" as const,
            ipcCodes: strategy.ipcCodes,
          },
        ]
      : []),
    ...(baseKeywords.length > 2
      ? [
          {
            id: "expanded",
            purpose: "EXPANDED_TERM" as const,
            label: "扩展术语补充召回",
            keywords: baseKeywords.slice(2, 7),
            keywordMatch: "any" as const,
            ipcCodes: [],
          },
        ]
      : []),
    {
      id: "semantic",
      purpose: "SEMANTIC" as const,
      label: "语义相似方案补充召回（待向量库接入）",
      keywords: baseKeywords.slice(0, 1),
      keywordMatch: "any" as const,
      ipcCodes: strategy.ipcCodes,
      semanticQuery: [
        disclosure.inventionName,
        disclosure.technicalSolution,
        ...disclosure.keyTechnicalFeatures.slice(0, 4),
      ]
        .filter(Boolean)
        .join("；")
        .slice(0, 2_000),
    },
  ].filter((route) => route.keywords.length);

  return retrievalPlanSchema.parse({ features, routes: routes.slice(0, 8) });
}
