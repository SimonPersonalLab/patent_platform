import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { recallQaEvidenceSchema } from "../rag/evidence-history";
import {
  qaPatentQuerySchema,
  qaPatentReadSchema,
  type QaEvidenceSession,
} from "../rag/patent-qa";

export const qaEvidenceContextKey = "qaEvidenceSession";

export const queryQaPatentsTool = createTool({
  id: "query-qa-patents",
  description:
    "只读查询本地专利库；一般介绍和列举仅返回标题摘要，详细了解/技术方案/专利对比自动读取权利要求及说明书，仅问权利要求时只读取权利要求。取证范围由服务端根据用户问题限定，模型不得擅自扩大。保留用户条件，公开号使用docNumber，不放关键词。最多10件，不支持申请日期或法律状态过滤。内部ID及运行信息不得输出给用户。",
  inputSchema: qaPatentQuerySchema,
  execute: async (input, context) =>
    (
      context.requestContext.get(qaEvidenceContextKey) as QaEvidenceSession
    ).search(input),
});

export const readQaPatentTool = createTool({
  id: "read-qa-patent",
  description:
    "按问题读取本会话专利原文相关分段，受token预算限制。query填写需要分析的问题，section选择权利要求或说明书；需要补充时使用reading.nextChunk作为startChunk继续读取。complete=false不能声称全文分析。每次最多两件，ID必须来自本会话，不能猜测。",
  inputSchema: qaPatentReadSchema,
  execute: async ({ ids, ...options }, context) =>
    (
      context.requestContext.get(qaEvidenceContextKey) as QaEvidenceSession
    ).detail(ids, options),
});

export const queryQaKnowledgeTool = createTool({
  id: "query-qa-knowledge",
  description:
    "检索 WeKnora 资料，回答申请流程、撰写规范、制度、系统使用问题时使用；混合问题可同时调用专利查询工具。本轮只检索一次，query应包含需要的完整问题。",
  inputSchema: z.object({ query: z.string().trim().min(1).max(1000) }),
  execute: async ({ query }, context) =>
    (
      context.requestContext.get(qaEvidenceContextKey) as QaEvidenceSession
    ).knowledge(query),
});

export const recallQaEvidenceTool = createTool({
  id: "recall-qa-evidence",
  description:
    "回查当前问答会话逐轮保存的原始专利和知识库证据。先用 action=list 查看轮次、主题、专利原始顺序和回答消息ID；再用 action=read 加 turnNumber 或 messageId 读取指定一轮。适用于第一轮第二件、较早的专利比较、摘要记忆中不确定的编号。不能访问其他会话。",
  inputSchema: recallQaEvidenceSchema,
  execute: async (input, context) =>
    (
      context.requestContext.get(qaEvidenceContextKey) as QaEvidenceSession
    ).recallEvidence(input),
});
