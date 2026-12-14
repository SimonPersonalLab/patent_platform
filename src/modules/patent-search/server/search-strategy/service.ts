import { auxiliaryModelTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { z } from "zod";
import { traceStage } from "@/infrastructure/observability/process-trace";
import { describeMaterialError } from "@/modules/disclosure/server/services/disclosure-parse/indexed-parser";
import {
  extractDisclosureSearchKeywords,
  parsedDisclosureSchema,
} from "@/modules/disclosure/server/services/disclosure-parse/service";
import { recommendIPC } from "@/modules/patent-search/server/services/search-formula-generation/service";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import {
  getDisclosureKeywordSource,
  disclosureSearchLimits,
} from "@/modules/patent-search/domain/keyword-policy";
import { groupSearchKeywords } from "./keyword-grouping";
import { searchFormulaStrategySchema } from "../../contracts/search-formula";
import {
  keywordExtractionTimeoutMs,
  preparationCall,
  withPreparationBudget,
} from "../preparation-budget";

export const patentSearchStrategyInputSchema = z.object({
  disclosure: parsedDisclosureSchema,
  keywords: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(15)
    .optional(),
  ipcCodes: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
});

export const patentSearchStrategySchema = searchFormulaStrategySchema.extend({
  topic: z.string().trim().min(1).max(300),
  ipcDescriptions: z.record(z.string()).optional(),
});

export type PatentSearchStrategy = z.infer<typeof patentSearchStrategySchema>;

export type StrategyDiagnosticStage =
  | "extract_keywords"
  | "recommend_ipc"
  | "strategy_agent"
  | "validate_strategy";
export type StrategyDiagnostics = {
  run<T>(stage: StrategyDiagnosticStage, action: () => Promise<T>): Promise<T>;
};

function unique(items: string[]) {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

function ipcRecommendationTopic(
  disclosure: z.infer<typeof parsedDisclosureSchema>,
) {
  return [
    disclosure.inventionName,
    disclosure.technicalField,
    disclosure.technicalSolution,
    disclosure.protectionPoints,
    ...disclosure.keyTechnicalFeatures,
  ]
    .filter(Boolean)
    .join("；")
    .slice(0, 500);
}

function searchTopic(disclosure: z.infer<typeof parsedDisclosureSchema>) {
  return (
    disclosure.inventionName ||
    disclosure.technicalSolution.slice(0, 300) ||
    disclosure.technicalField
  ).slice(0, 300);
}

/**
 * 交底书检索策略的统一入口，供检索式生成和检索报告的第一步共同调用。
 * 用户传入的关键词、IPC/CPC 优先级最高；缺少 IPC/CPC 时自动生成待确认的建议。
 */
export async function generatePatentSearchStrategy(
  input: z.input<typeof patentSearchStrategyInputSchema>,
  diagnostics?: StrategyDiagnostics,
): Promise<PatentSearchStrategy> {
  return withPreparationBudget(() => prepareStrategy(input, diagnostics));
}

async function prepareStrategy(
  input: z.input<typeof patentSearchStrategyInputSchema>,
  diagnostics?: StrategyDiagnostics,
): Promise<PatentSearchStrategy> {
  const run: StrategyDiagnostics["run"] =
    diagnostics?.run ||
    ((stage, action) => traceStage(`strategy.${stage}`, action));
  const inputData = patentSearchStrategyInputSchema.parse(input);
  const { disclosure } = inputData;
  const limits = disclosureSearchLimits(disclosure);
  const ipcDescriptions: Record<string, string> = Object.fromEntries(
    disclosure.ipcSuggestions.map((item) => [item.code, item.name]),
  );
  // 栏目解析完成后，提词与 IPC 推荐互不依赖，同时启动并收集所有结果。
  const [keywordResult, ipcResult] = await Promise.allSettled([
    run("extract_keywords", async () =>
      inputData.keywords?.length
        ? inputData.keywords
        : disclosure.searchKeywords.length
          ? disclosure.searchKeywords
          : extractDisclosureSearchKeywords(disclosure),
    ),
    run("recommend_ipc", async () => {
      const codes = unique(
        inputData.ipcCodes?.length
          ? inputData.ipcCodes
          : disclosure.ipcSuggestions.map((item) => item.code),
      ).slice(0, inputData.ipcCodes?.length ? 10 : limits.ipcCodes);
      if (codes.length) return codes;
      const topic = ipcRecommendationTopic(disclosure);
      return topic
        ? unique(
            (
              await preparationCall(
                (signal) => recommendIPC(topic, limits.ipcCodes, { signal }),
                auxiliaryModelTimeoutMs(),
              )
            ).map((item) => {
              ipcDescriptions[item.code] = item.description || "";
              return item.code;
            }),
          ).slice(0, limits.ipcCodes)
        : [];
    }),
  ]);
  if (keywordResult.status === "rejected") {
    const cause = keywordResult.reason as {
      name?: string;
      status?: number;
      message?: string;
      deadlineScope?: "stage" | "overall";
    };
    const error = new Error(
      cause.status === 429
        ? "关键词提取遇到模型限流，请稍后重试；成功解析的正文已短暂保留。"
        : cause.status === 408 ||
            cause.status === 504 ||
            /timeout|abort/i.test(`${cause.name} ${cause.message}`)
          ? cause.deadlineScope === "overall"
            ? "检索策略准备流程整体超时，关键词提取未完成；成功解析的正文已短暂保留。"
            : cause.deadlineScope === "stage"
              ? `关键词提取超时（单次等待上限 ${keywordExtractionTimeoutMs() / 1000} 秒），请重试；成功解析的正文已短暂保留。`
              : "关键词提取超时，请重试；成功解析的正文已短暂保留。"
          : "关键词提取失败，请重试或手动填写；成功解析的正文已短暂保留。",
    );
    error.name = "DisclosureKeywordsExtractionError";
    throw error;
  }
  const selectedKeywords = keywordResult.value;
  const keywords = unique(selectedKeywords).slice(
    0,
    inputData.keywords?.length ? 15 : limits.keywords,
  );
  if (!keywords.length) {
    const error = new Error(
      "未从交底书标题、核心技术方案或技术保护点中提取到有效关键词，请补充这些栏目后重新上传",
    );
    error.name = "DisclosureKeywordsMissingError";
    throw error;
  }
  const selectedIpcCodes =
    ipcResult.status === "fulfilled" ? ipcResult.value : [];
  if (ipcResult.status === "rejected") {
    console.warn(
      "Patent search strategy IPC recommendation failed; continuing without IPC:",
      ipcResult.reason instanceof Error
        ? ipcResult.reason.message
        : "unknown error",
    );
  }

  let groupingWarning = "";
  const response =
    keywords.length === 1
      ? {
          object: {
            keywordGroups: [{ keywords, operator: "AND" }],
            rationale: "关键词取自交底书原文，请确认检索条件。",
          },
        }
      : await run("strategy_agent", () =>
          preparationCall(
            async (signal) => ({
              object: await groupSearchKeywords(
                { selectedKeywords: keywords, selectedIpcCodes },
                signal,
              ),
            }),
            auxiliaryModelTimeoutMs(),
          ),
        ).catch((error: unknown) => {
          const timedOut = /timeout|abort/i.test(
            `${(error as Error).name} ${(error as Error).message}`,
          );
          groupingWarning = `${timedOut ? "关键词语义分组超时" : "关键词语义分组未完成"}：${describeMaterialError(error)}；暂按独立 AND 条件排列，请确认或修改分组。`;
          return { object: undefined };
        });
  // 词表与分类号由调用方确定；模型只负责语义分组，不能用空数组覆盖已提取数据。
  const raw = response.object as Record<string, unknown> | undefined;
  const relationSchema =
    searchFormulaStrategySchema.shape.keywordGroups.element;
  const relations = Array.isArray(raw?.keywordGroups)
    ? raw.keywordGroups.flatMap((group) => {
        const parsed = relationSchema.safeParse(group);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const keywordGroups = normalizeKeywordGroups(keywords, relations);
  const warnings = [
    ...(disclosure.parseWarnings || []),
    ...(ipcResult.status === "rejected" ? [`IPC 推荐未完成：${describeMaterialError(ipcResult.reason)}；当前未加入分类号，请确认或手动补充。`] : []),
    ...(groupingWarning ? [groupingWarning] : []),
  ];

  return run("validate_strategy", async () =>
    patentSearchStrategySchema.parse({
      ...(warnings.length ? { warnings } : {}),
      rationale: (typeof raw?.rationale === "string" && raw.rationale.trim()
          ? raw.rationale
          : "关键词取自交底书；未确认同义关系的词分别使用 AND，请审核关键词和分类号。").slice(0, 1000),
      topic: searchTopic(disclosure),
      keywords,
      ipcCodes: selectedIpcCodes,
      ipcDescriptions,
      keywordGroups,
    }),
  );
}
