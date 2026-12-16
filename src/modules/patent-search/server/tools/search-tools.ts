import { createTool } from "@mastra/core/tools";
import { z } from "zod";

import { generateKeywords } from "@/modules/patent-search/server/services/keyword-recommendation/service";
import {
  generateFormula,
  recommendIPC,
} from "@/modules/patent-search/server/services/search-formula-generation/service";
import { searchPatents, searchPatentsPostgres } from "@/modules/patent-search/server/services/patent-search/service";
import { OpenSearchNotConfiguredError, OpenSearchUnavailableError } from "@/modules/patent-search/server/search/client";
import { patentSearchStrategySchema, searchStrategySchema } from "../../contracts/agent";
import { ipcDiagnosticMessage, ipcFailureCode, type IpcDiagnosticCode } from "../ipc/diagnostics";
import {
  approvedSearchContextKey,
  consumeApprovedSearch,
  type ApprovedSearch,
} from "../search-approval";

const nextActionMessage =
  "本工具只提供辅助信息，尚未查询专利数据库。如果用户要求真实检索，请继续调用 searchPatentsTool。";

const keywordOutputSchema = z.object({
  recommendations: z.array(z.string()),
  nextAction: z.string(),
});

function normalizeRecommendations(value: unknown) {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const items = Array.isArray(record.recommendations)
    ? record.recommendations
    : Object.values(record).flatMap((value) =>
        Array.isArray(value) ? value : [],
      );
  return [
    ...new Set(items.map((item) => String(item).trim()).filter(Boolean)),
  ].slice(0, 15);
}

export const recommendKeywordsTool = createTool({
  id: "recommend-keywords",
  description:
    "仅当用户明确要求扩展关键词或补充同义词时使用。根据技术主题生成检索扩展词；不会查询专利数据库。",
  inputSchema: z.object({
    topic: z.string().trim().min(1).max(300),
    desiredCount: z.coerce.number().int().min(3).max(12).default(8),
  }),
  outputSchema: keywordOutputSchema,
  execute: async ({ topic, desiredCount }) => ({
    recommendations: normalizeRecommendations(
      await generateKeywords({ coreKeyword: topic, desiredCount }),
    ),
    nextAction: nextActionMessage,
  }),
});

export const recommendIpcTool = createTool({
  id: "recommend-ipc",
  description:
    "准备有技术主题的专利检索时调用，返回自动填入可编辑筛选条件的 IPC 候选；不单独询问是否采用，不会查询专利数据库。",
  inputSchema: z.object({ topic: z.string().trim().min(1).max(500) }),
  outputSchema: z.object({
    items: z
      .array(z.object({ code: z.string(), description: z.string() }))
      .max(8),
    nextAction: z.string(),
    warning: z.string().optional(),
  }),
  execute: async ({ topic }) => {
    const diagnostics = new Set<IpcDiagnosticCode>();
    try {
      const items = (await recommendIPC(topic, 5, { useCorpus: false, onDiagnostic: code => diagnostics.add(code) })).slice(0, 8);
      if (!items.length && !diagnostics.size) diagnostics.add("IPC_NO_MATCH");
      return { items, nextAction: `${nextActionMessage} 返回的有效 IPC 自动填入 ipcCodes，用户可在筛选条件中修改或清空；不要另行询问是否全部使用，不要只将编号写在 warnings 中。`,
        ...(diagnostics.size ? { warning: [...diagnostics].map(ipcDiagnosticMessage).join("；") } : {}) };
    } catch (error) {
      // IPC 为辅助建议，非法 JSON 或单次推荐超时不能阻断关键词策略确认。
      return {
        items: [],
        warning: `IPC 推荐未完成：${ipcDiagnosticMessage(ipcFailureCode(error, "recommendation"))} 未自动添加分类号，可继续关键词检索或手动填写 IPC。`,
        nextAction: `${nextActionMessage} 仅保留用户明确给出的 IPC，不得自行编造分类号，并在策略 warnings 中说明推荐未完成。`,
      };
    }
  },
});

export const generateSearchFormulaTool = createTool({
  id: "generate-search-formula",
  description:
    "仅当用户明确要求生成检索式时使用。基于关键词和 IPC 分类号生成 Incopat 格式检索式；不会查询专利数据库。",
  inputSchema: z.object({
    keywords: z.array(z.string()).min(1).max(15),
    ipcCodes: z.array(z.string()).max(10),
  }),
  outputSchema: z.object({ formula: z.string(), nextAction: z.string() }),
  execute: async ({ keywords, ipcCodes }) => ({
    ...(await generateFormula({
      keywords,
      ipcCodes,
      outputFormat: ipcCodes.length ? "format1" : "format2",
    })),
    nextAction: nextActionMessage,
  }),
});

export const searchPatentsTool = createTool({
  id: "search-patents-after-approval",
  strict: true,
  description:
    "用户要求检索、查找或查询专利时使用。执行前需要用户确认检索策略，确认后通过统一专利检索服务返回真实数据。",
  requireApproval: true,
  inputSchema: searchStrategySchema,
  outputSchema: z.object({
    strategy: patentSearchStrategySchema,
    relaxed: z.boolean().optional(),
    relaxationNote: z.string().optional(),
    total: z.number().int().nonnegative(),
    limit: z.number().int().min(1).max(50),
    offset: z.number().int().nonnegative(),
    items: z.array(z.unknown()),
    totalIsExact: z.boolean().optional(),
    paginatedAll: z.boolean().optional(),
    nextCursor: z.string().optional(),
    degraded: z.boolean().optional(),
    degradedSample: z.boolean().optional(),
    effectiveSearchScope: z.literal("title_abstract").optional(),
    degradationNotice: z.string().optional(),
    retrieval: z
      .object({
        backend: z.literal("opensearch"),
        vector: z.object({ status: z.string(), count: z.number() }),
        warnings: z.array(z.string()),
        windowed: z.boolean().optional(),
      })
      .optional(),
  }),
  execute: async (_strategy, context) => {
    // 执行参数来自服务端保存的用户确认；模型原参数不得覆盖用户修改。
    const effectiveStrategy = consumeApprovedSearch(
      context.requestContext.get(approvedSearchContextKey) as
        | ApprovedSearch
        | undefined,
      context.agent?.toolCallId,
    );
    const params = {
      ...effectiveStrategy,
      searchScope: "all" as const,
      browseAll: true as const,
      limit: 10,
    };
    let result;
    try {
      result = await searchPatents(params);
    } catch (error) {
      if (!(error instanceof OpenSearchNotConfiguredError) && !(error instanceof OpenSearchUnavailableError)) throw error;
      result = await searchPatentsPostgres(params, error instanceof OpenSearchNotConfiguredError ? "not_configured" : "unavailable");
    }
    return { strategy: effectiveStrategy, relaxed: false, ...result };
  },
});
