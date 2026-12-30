import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { prepareSelectedReferences, ReportMaterialError } from "@/modules/report/server/direct-report";
import { patentSearchStrategySchema } from "@/modules/patent-search/contracts/agent";
import { reportApprovalSchema } from "@/modules/report/contracts";
import { parseClassificationReview, ReviewInputError, usesScopedReview } from "@/modules/report/server/classification-review";
import { reportEvaluationConfirmationSchema } from "@/modules/report/domain/evaluation-confirmation";
import { resumeReportWorkflow } from "@/modules/report/server/runtime";
import {
  claimReportApproval,
  getReportTask,
} from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const stepByKind = {
  strategy: "confirm-report-strategy",
  "document-selection": "select-report-documents",
  "classification-review": "review-report-classifications",
  "evaluation-input": "collect-report-evaluation-input",
  "final-report": "confirm-final-report",
} as const;

const requestSchema = reportApprovalSchema.extend({
  regenerate: z.boolean().optional(),
  kind: z.enum([
    "strategy",
    "document-selection",
    "classification-review",
    "evaluation-input",
    "final-report",
  ]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const input = requestSchema.parse(await request.json());
    if (input.decision === "approve" && input.kind === "evaluation-input") {
      const data = z.object({ evaluationConfirmation: reportEvaluationConfirmationSchema }).parse(input.data);
      input.data = data;
    }
    if (input.decision === "approve" && input.kind === "final-report") {
      input.data = z.object({ conclusion: z.string().trim().min(1).max(20_000) }).parse(input.data);
    }
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await params).id);
    if (!task || !["awaiting_approval", "completed"].includes(task.status))
      return Response.json({ error: "没有待处理的报告确认" }, { status: 404 });
    const regenerate = input.regenerate && input.decision === "approve" &&
      (input.kind === "document-selection" && !!task.state?.searchResult ||
        input.kind === "classification-review" && !!task.state?.classifications ||
        input.kind === "evaluation-input" && !!task.state?.classifications && !!task.state?.evaluationConfirmation);
    if (!regenerate && (task.status !== "awaiting_approval" || task.pendingApproval?.kind !== input.kind))
      return Response.json(
        { error: "确认步骤与当前报告状态不匹配" },
        { status: 409 },
      );
    if (input.decision === "approve" && input.kind === "final-report" &&
      !reportEvaluationConfirmationSchema.safeParse(task.state?.evaluationConfirmation).success)
      return Response.json(
        { error: "请先返回提案评估，确认用途前景、授权前景和提案等级" },
        { status: 409 },
      );
    if (input.decision === "approve" && input.kind === "strategy" && task.state?.manualSearch) {
      if (task.state.keywordPlan) {
        const { confirmKeywordSearch } = await import("@/modules/report/server/keyword-search");
        try {
          input.data = confirmKeywordSearch(task.state.keywordPlan, input.data);
        } catch (error) {
          const message = error instanceof z.ZodError ? error.issues[0].message : error instanceof Error ? error.message : "请核对检索式";
          return Response.json({ error: message }, { status: 400 });
        }
      } else {
        input.data = z.object({ manualSearch: patentSearchStrategySchema }).parse(input.data);
      }
    }
    if (input.decision === "approve" && input.kind === "document-selection") {
      if (!task.state) return Response.json({ error: "报告缺少候选快照，请重新检索" }, { status: 409 });
      input.data = await prepareSelectedReferences(input.data, task.state);
    }
    if (input.decision === "approve" && input.kind === "classification-review") {
      if (!task.state?.classifications) return Response.json({ error: "缺少比对记录，请重新比对" }, { status: 409 });
      const data = parseClassificationReview(task.state, input.data);
      const original = new Map(task.state.classifications.map(row => [row.patent.id, row.classification.category]));
      if (usesScopedReview(task.state) && data.classifications.some(row => original.get(row.patent.id) !== row.classification.category))
        throw new ReviewInputError("请先确认方案，再按方案修改文献类型");
      input.data = data;
    }
    if (regenerate && task.state) {
      const { runFromReportSnapshot } = await import("@/modules/report/server/runtime");
      const { reportWorkflowContextSchema } = await import("@/modules/report/contracts");
      const state = reportWorkflowContextSchema.parse(task.state);
      // 去掉这次明确要求重算的结果，不更改原始报告。
      const { evaluation, conclusion, reportDate, evaluationInput, ...base } = state;
      const { classifications, classificationV2, agentTargetClassifications, previousClassifications,
        excludedUploadedReferences, excludedSearchPatents, claimParseIssues, authorizationBasis,
        enforceabilityAssessment, evaluationConfirmation, ...beforeSelection } = base;
      const report = await runFromReportSnapshot(task, resourceId, {
        ...(input.kind === "document-selection" ? beforeSelection : base), returnTo: input.kind,
      }, { step: stepByKind[input.kind], data: input.data });
      return Response.json({ report });
    }
    const claimedTask = await claimReportApproval(
      resourceId,
      task.id,
      input.kind,
    );
    if (!claimedTask)
      return Response.json(
        { error: "该确认已处理，请刷新报告状态" },
        { status: 409 },
      );
    const report = await resumeReportWorkflow({
      task: claimedTask,
      resourceId,
      step: stepByKind[input.kind],
      resumeData: { decision: input.decision, data: input.data },
      restoreOnCancel: task,
    });
    return Response.json({ report });
  } catch (error) {
    if (error instanceof ReviewInputError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof ReportMaterialError) return Response.json({ error: error.message }, { status: 422 });
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "报告确认参数不正确" }, { status: 400 });
    console.error("Resume report workflow failed", error);
    return Response.json({ error: "报告工作流恢复失败" }, { status: 500 });
  }
}
