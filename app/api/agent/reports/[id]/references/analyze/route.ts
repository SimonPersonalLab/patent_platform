import { z } from "zod";
import { uploadedPatentReferenceSchema } from "@/modules/patents/server/services/uploaded-patent/service";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { reportWorkflowContextSchema } from "@/modules/report/contracts";
import { prepareReferenceReanalysis } from "@/modules/report/server/reference-selection";
import { restartReportWorkflow } from "@/modules/report/server/runtime";
import { claimReportApproval, getReportTask, updateReportTask } from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  uploadedReferences: z.array(uploadedPatentReferenceSchema).max(10),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const input = requestSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await params).id);
    const kind = task?.pendingApproval?.kind;
    const revisit = task?.status === "completed" || kind === "evaluation-input" || kind === "final-report";
    if (!task || (!revisit && (task.status !== "awaiting_approval" || kind !== "classification-review")))
      return Response.json({ error: "当前报告不能重新分析文献" }, { status: 409 });
    const state = reportWorkflowContextSchema.safeParse(task.state);
    if (!state.success)
      return Response.json({ error: "报告状态不完整，无法重新分析" }, { status: 422 });
    if (state.data.selectedPatentIds?.length === 0 && !input.uploadedReferences.length)
      return Response.json({ error: "请保留至少一篇对比文献，或返回重新选择专利" }, { status: 422 });
    if (revisit) {
      const { runFromReportSnapshot } = await import("@/modules/report/server/runtime");
      const report = await runFromReportSnapshot(task, resourceId, prepareReferenceReanalysis(state.data, input.uploadedReferences));
      return Response.json({ report });
    }
    const claimedTask = await claimReportApproval(resourceId, task.id, "classification-review");
    if (!claimedTask)
      return Response.json({ error: "报告正在处理，请刷新后重试" }, { status: 409 });
    try {
      const report = await restartReportWorkflow({
        task: claimedTask,
        resourceId,
        state: prepareReferenceReanalysis(state.data, input.uploadedReferences),
        restoreOnFailure: task,
      });
      if (!report || report.status === "failed")
        throw new Error(report?.errorMessage || "补充文献分析未完成");
      return Response.json({ report });
    } catch (error) {
      // 补充分析失败可重试，不能让旧报告变成失败状态并丢失结果入口。
      await updateReportTask(resourceId, task.id, {
        status: task.status,
        currentStage: task.currentStage,
        state: task.state,
        pendingApproval: task.pendingApproval,
        errorMessage: task.errorMessage,
        workflowRunId: task.workflowRunId,
      });
      console.error("Reanalyze report references failed; previous report restored", error);
      const message = error instanceof Error ? error.message : "";
      const reason = message.includes('features')
        ? "模型未返回有效的目标技术特征，请重试补充分析。"
        : "补充文献分析未完成，请重试。";
      return Response.json({ error: `${reason}原有结果已保留。` }, { status: 500 });
    }
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "上传文献参数不正确" }, { status: 400 });
    console.error("Reanalyze report references failed", error);
    return Response.json({ error: "重新分析文献失败" }, { status: 500 });
  }
}
