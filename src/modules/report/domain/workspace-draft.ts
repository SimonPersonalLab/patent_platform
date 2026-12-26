import { explorationSchema, resultPageSchema } from "../../patent-search/contracts/exploration";
import { z } from "zod";
import { reportEvaluationDraftSchema } from "./evaluation-confirmation";
import { manualScopesSchema, targetCategoryEditsSchema } from "./manual-target-categories";
import { reportWorkflowContextSchema } from "../contracts";
import { retrievalPlanSchema } from "../../patent-search/contracts/retrieval";
import { formulaLabelsSchema, searchStrategyFieldsSchema } from "../../patent-search/contracts/agent";
import { resultFilterSchema } from "./result-sources";

// 草稿允许空值和未完成的输入。检索结果、证据和自动评估始终由服务端任务提供。
const strategy = searchStrategyFieldsSchema.extend({
  // 历史检索式允许比现行生成入口更多的词，执行时仍校验实际提交的表达式。
  keywords: z.array(z.string().max(200)).max(30).default([]),
  ipcCodes: z.array(z.string().max(30)).max(20).default([]),
  keywordGroups: z.array(z.object({
    keywords: z.array(z.string().max(200)).max(20), operator: z.enum(["AND", "OR"]),
  })).max(30).optional(),
  topic: z.string().max(300), formula: z.string().max(120000).optional(),
  formulaLabels: formulaLabelsSchema.optional(),
  exploration: explorationSchema.optional(),
  applicant: z.string().max(200).optional(), docNumber: z.string().max(40).optional(),
  dateFrom: z.string().optional(), dateTo: z.string().optional(),
  appDateFrom: z.string().optional(), appDateTo: z.string().optional(),
});
// 编辑中允许暂时删空一组词。真正检索时仍使用完整的检索计划校验。
const draftPlan = retrievalPlanSchema.innerType();
const id = z.string().max(128).nullable();
export const formulaViews = ["source", "editor"] as const;
export const searchViews = ["conditions", "results"] as const;
export const reportViews = ["materials", "review", "evaluation", "preview"] as const;
// 旧草稿的完成页与下载前的预览页现在共用一个界面。
const reportViewSchema = z.preprocess(view => view === "completed" ? "preview" : view, z.enum(reportViews));
// 草稿只记录选篇和收藏的简要书目信息。报告提交时仍须从专利库核验。
const reference = z.object({
  id: z.string().max(128), title: z.string().max(1000), docNumber: z.string().max(40),
  country: z.string().max(10).optional(), kind: z.string().max(20), pubDate: z.string().max(40),
});
export type SearchReference = z.infer<typeof reference>;
export const workspaceDraftSchema = z.object({
  tool: z.enum(["formula", "search", "report"]),
  checkpoint: z.string().max(320),
  formula: z.object({
    id, view: z.enum(formulaViews), mode: z.enum(["text", "keywords", "file"]),
    text: z.string().max(120000).nullable(), keywords: z.string().max(2000),
    fileKey: z.string().uuid().optional(), strategy: strategy.optional(), plan: draftPlan.optional(),
    preview: z.string().max(120000).optional(), previewMode: z.enum(["keywords", "keywords_ipc", "ipc"]).optional(),
    confirmed: z.string().max(120000),
  }),
  search: z.object({
    id, view: z.enum(searchViews), grouped: z.boolean().optional(), query: strategy.nullable(),
    picked: z.array(reference).optional(), favorites: z.array(reference).max(100).optional(),
    against: resultPageSchema.shape.against,
    cursors: z.array(resultPageSchema.shape.cursor.unwrap()).optional(), channel: resultPageSchema.shape.channel,
    selection: z.array(z.string()), page: z.number().int().positive(),
    filter: z.string().max(2000), onlySelected: z.boolean(), resultFilter: resultFilterSchema.optional(),
  }),
  report: z.object({
    id, checkpoint: z.string().max(320).optional(), view: reportViewSchema,
    sourceId: id, ids: z.array(z.string()),
    solution: z.string().max(120000).nullable(), numbers: z.string().max(500),
    publications: z.array(z.object({
      fromSearch: z.boolean().optional(), title: z.string().max(1000), docNumber: z.string().max(40), kind: z.string().max(20).optional(), pubDate: z.string().max(40).optional(),
    })).optional(),
    uploads: reportWorkflowContextSchema.shape.uploadedReferences.unwrap(),
    categories: z.array(z.object({ id: z.string(), category: targetCategoryEditsSchema.element.shape.category })),
    targetEdits: targetCategoryEditsSchema,
    manualScopes: manualScopesSchema.optional(),
    evaluation: reportEvaluationDraftSchema, conclusion: z.string().max(20000),
  }),
});
export type WorkspaceDraft = z.infer<typeof workspaceDraftSchema>;
export type ReportView = WorkspaceDraft["report"]["view"];
export type ResultView = Pick<WorkspaceDraft["search"], "page" | "filter" | "onlySelected" | "resultFilter" | "cursors" | "channel" | "against">;
export const initialResults: ResultView = { page: 1, filter: "", onlySelected: false };
export function checkpoint(task: { id: string; workflowRunId: string; currentStage: string; status: string }) {
  return [task.id, task.workflowRunId, task.currentStage, task.status].join("/");
}
