import { createStructuredModel } from "@/infrastructure/ai/task-model";
import { modelTimeout, slowModelProfile, auxiliaryModelTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { RunnableSequence } from "@langchain/core/runnables";
import { StringOutputParser } from "@langchain/core/output_parsers";
import { z } from "zod";
import {
  buildPatentSearchFormula,
  normalizeKeywordGroups,
} from "../../../domain/formula-builder";

const KEYWORD_EXTENSION_TEMPLATE = `你是一位资深的专利检索专家。请根据核心关键词生成扩展关联词。

核心关键词：{coreKeywords}

生成要求：
1. 扩展词应涵盖同义词、近义词、上下位概念、技术关联词
2. 扩展词数量限制在5个以内
3. 扩展词必须专业、精准，符合专利数据库的常用术语习惯
4. 输出格式：纯文本，用顿号"、"分隔，不要编号、不要列表符号

请直接输出扩展词，不要有任何其他内容。`;

const KEYWORD_RELATION_TEMPLATE = `你是一位资深的专利检索专家。请分析以下关键词之间的逻辑关系。

关键词列表：{keywords}

分析要求：
1. 只识别可相互替代的同义词、近义词、标准缩写、中英文对译词或同一概念明确的下位词，将其放在同一组，operator为OR。
2. 相关但独立的技术概念必须分为不同组，每组一个关键词、operator为AND；组与组之间由程序统一使用AND。
3. 例如“电动机”和“电机”可放入OR组；“新能源汽车”“非均匀气隙”“烧结钕铁硼”“聚磁式转子”属于不同概念，必须分别成组，不能因为同属一项技术就用OR。
4. “石墨烯”和“导热涂层”是材料与结构关系，不是同义词，使用AND。不能确认是同义或近义关系时，分别成组使用AND。
5. 每个输入关键词必须且只能出现一次，不得新增、删除、改写关键词，不要输出检索式或在关键词中插入运算符。
6. 输出格式：JSON数组，每个元素包含keywords数组（同一概念的关键词列表）和operator（AND或OR）。

请直接输出JSON，不要有任何其他内容。`;

const keywordExtensionPromptTemplate = ChatPromptTemplate.fromTemplate(
  KEYWORD_EXTENSION_TEMPLATE,
);
const keywordRelationPromptTemplate = ChatPromptTemplate.fromTemplate(
  KEYWORD_RELATION_TEMPLATE,
);
const model = createStructuredModel({ temperature: 0.1, timeout: modelTimeout("AI_TEXT_TIMEOUT_MS", 120000, 300000), maxRetries: slowModelProfile() ? 0 : 1, streaming: false, qwenThinkingMode: "disabled" });

const stringOutputParser = new StringOutputParser();

const keywordExtensionChain = RunnableSequence.from([
  keywordExtensionPromptTemplate,
  model,
  stringOutputParser,
]);

const keywordRelationChain = RunnableSequence.from([
  keywordRelationPromptTemplate,
  createStructuredModel({ temperature: 0.1, timeout: auxiliaryModelTimeoutMs(), maxRetries: 0, qwenThinkingMode: "disabled" }),
  stringOutputParser,
]);

export async function extendKeywords(
  coreKeywords: string[],
): Promise<string[]> {
  try {
    const keywordsStr = coreKeywords.join("、");
    const result = await keywordExtensionChain.invoke({
      coreKeywords: keywordsStr,
    });
    const extendedKeywords = result
      .split("、")
      .map((k) => k.trim())
      .filter((k) => k);
    return extendedKeywords.slice(0, 5);
  } catch (error) {
    console.error("关键词扩展时发生错误:", error);
    throw new Error("关键词扩展失败");
  }
}

export async function analyzeKeywordRelations(
  keywords: string[],
  options: { signal?: AbortSignal } = {},
): Promise<Array<{ keywords: string[]; operator: "AND" | "OR" }>> {
  try {
    const keywordsStr = JSON.stringify(keywords);
    const result = await keywordRelationChain.invoke({ keywords: keywordsStr }, options);
    const relations = z
      .array(
        z.object({
          keywords: z.array(z.string().trim().min(1)),
          operator: z.enum(["AND", "OR"]),
        }),
      )
      .parse(
        JSON.parse(
          result.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""),
        ),
      );
    return normalizeKeywordGroups(keywords, relations);
  } catch (error) {
    console.error("关键词关系分析时发生错误:", error);
    throw new Error("关键词关系分析失败", { cause: error });
  }
}

export { recommendIPC } from "../../ipc/recommendation";

export async function generateFormula(params: {
  keywords: string[];
  ipcCodes: string[];
  outputFormat: "format1" | "format2";
}, options: { signal?: AbortSignal } = {}): Promise<{
  formula: string;
  groupingSource: "ai" | "rules";
  notice?: string;
}> {
  try {
    const { keywords, ipcCodes, outputFormat } = params;

    let groups: Awaited<ReturnType<typeof analyzeKeywordRelations>> = [];
    let notice: string | undefined;
    try {
      groups = await analyzeKeywordRelations(keywords, options);
    } catch (error) {
      let cause: unknown = error;
      let rateLimited = false;
      for (
        let depth = 0;
        depth < 4 && cause && typeof cause === "object";
        depth++
      ) {
        const record = cause as {
          status?: number;
          message?: string;
          cause?: unknown;
        };
        rateLimited ||=
          record.status === 429 ||
          /\b429\b|rate.?limit|速率限制/i.test(record.message || "");
        cause = record.cause;
      }
      notice = `${rateLimited ? "模型接口限流" : "AI 关键词分组暂不可用"}，已按现有关键词使用 AND 连接生成检索式；未自动合并同义词，可手动调整 AND、OR。`;
    }
    const formula = buildPatentSearchFormula(
      keywords,
      outputFormat === "format1" ? ipcCodes : [],
      groups,
    );

    return {
      formula,
      groupingSource: notice ? "rules" : "ai",
      ...(notice ? { notice } : {}),
    };
  } catch (error) {
    console.error("检索式生成时发生错误:", error);
    throw new Error("检索式生成失败");
  }
}

export async function streamFormula(params: {
  keywords: string[];
  ipcCodes: string[];
  outputFormat: "format1" | "format2";
}) {
  try {
    const { formula } = await generateFormula(params);
    // 完成语义分组后再输出完整表达式，流式与非流式共用同一套布尔规则。
    const stream = (async function* () {
      yield formula;
    })();

    return {
      stream,
    };
  } catch (error) {
    console.error("检索式流式生成时发生错误:", error);
    throw new Error("检索式流式生成失败");
  }
}

export { keywordExtensionChain, keywordRelationChain };
