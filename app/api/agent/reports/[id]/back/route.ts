import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { reportWorkflowContextSchema } from "@/modules/report/contracts";
import { restartReportWorkflow } from "@/modules/report/server/runtime";
import { getReportTask } from "@/modules/report/server/task-service";
import { reportEvaluationDraftSchema } from "@/modules/report/domain/evaluation-confirmation";

export const runtime = "nodejs";

const requestSchema = z.object({
  kind: z.enum([
    "document-selection",
    "classification-review",
    "evaluation-input",
    "final-report",
  ]),
  evaluationDraft: reportEvaluationDraftSchema.optional(),
});

const previous = {
  "document-selection": "strategy",
  "classification-review": "document-selection",
  "evaluation-input": "classification-review",
  "final-report": "evaluation-input",
} as const;

function rewind(
  state: z.infer<typeof reportWorkflowContextSchema>,
  target: (typeof previous)[keyof typeof previous],
) {
  const base = { ...state, status: "active" as const, returnTo: target };
  if (target === "strategy" || target === "document-selection") {
    // 重新选篇时复用原候选与勾选，重新检索时再清除旧候选。均不能沿用旧的分析结论。
    const {
      classifications, classificationV2, agentTargetClassifications, previousClassifications,
      excludedUploadedReferences, excludedSearchPatents, claimParseIssues, evaluationInput, authorizationBasis,
      enforceabilityAssessment, reportDate, evaluation, conclusion,
      ...selection
    } = base;
    if (target === "document-selection") return selection;
    const {
      retrievalRounds, retrievalWarnings, retrievalCandidateCount, searchResult,
      candidateScreening, preliminaryClassification, selectedPatentIds, additionalPatents, ...strategy
    } = selection;
    return strategy;
  }
  if (target === "classification-review") {
    const { evaluationInput, reportDate, evaluation, conclusion, ...rest } = base;
    return rest;
  }
  const { evaluation, conclusion, ...rest } = base;
  return rest;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { kind, evaluationDraft } = requestSchema.parse(await request.json());
    if (evaluationDraft && kind !== "evaluation-input") return Response.json({ error: "仅提案评估步骤可保存评估草稿" }, { status: 400 });
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await context.params).id);
    const reopeningCompletedReport = task?.status === "completed" && kind === "final-report";
    if (!task || (!reopeningCompletedReport && (task.status !== "awaiting_approval" || !task.pendingApproval)))
      return Response.json({ error: "当前没有可返回的确认步骤" }, { status: 409 });
    if (!reopeningCompletedReport && task.pendingApproval?.kind !== kind)
      return Response.json({ error: "返回步骤与当前报告状态不一致" }, { status: 409 });
    if (!task.state)
      return Response.json({ error: "报告状态不完整，无法返回上一步" }, { status: 422 });
    const report = await restartReportWorkflow({
      task,
      resourceId,
      state: rewind({ ...reportWorkflowContextSchema.parse(task.state), ...(evaluationDraft ? { evaluationDraft } : {}) }, previous[kind]),
    });
    return Response.json({ report });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "返回上一步参数不正确" }, { status: 400 });
    console.error("Return report workflow failed", error);
    return Response.json({ error: "返回上一步失败" }, { status: 500 });
  }
}
