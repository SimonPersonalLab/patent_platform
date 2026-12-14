import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { reportEvaluationDraftSchema } from "@/modules/report/domain/evaluation-confirmation";
import {
  getReportTask,
  savePendingEvaluationDraft,
} from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const draft = reportEvaluationDraftSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await context.params).id);
    if (!task)
      return Response.json(
        { error: "报告不存在、已过期或当前会话无权访问" },
        { status: 404 },
      );
    const saved = await savePendingEvaluationDraft(resourceId, task, draft);
    if (!saved)
      return Response.json(
        { error: "评估步骤已变化或记录已更新，请重新打开报告后保存" },
        { status: 409 },
      );
    return Response.json({ saved: true });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "评估草稿格式不正确" }, { status: 400 });
    console.error("Save report evaluation draft failed", error);
    return Response.json(
      { error: "评估草稿保存失败，请重试" },
      { status: 500 },
    );
  }
}
