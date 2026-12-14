import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { createConversation, titleFromMessage } from "@/modules/conversations/server/service";
import { prepareDirectReport, ReportMaterialError } from "@/modules/report/server/direct-report";
import { startReportWorkflow } from "@/modules/report/server/runtime";
import { createReportTask, reuseReportConversation } from "@/modules/report/server/task-service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const resourceId = await getAnonymousResourceId();
    const body = await request.json();
    const conversationId = z.string().uuid().optional().parse(body.conversationId);
    const existing = conversationId ? await reuseReportConversation(resourceId, conversationId) : null;
    if (conversationId && !existing) return Response.json({ error: "历史记录不存在或已过期" }, { status: 404 });
    const prepared = await prepareDirectReport(body);
    request.signal.throwIfAborted();
    const conversation = existing ?? await createConversation(resourceId, "report", titleFromMessage(prepared.disclosure.technicalSolution));
    const task = await createReportTask(resourceId, conversation.id);
    const report = await startReportWorkflow({ task, resourceId, ...prepared });
    return Response.json({ conversation, report }, { status: 201 });
  } catch (error) {
    if (error instanceof ReportMaterialError) return Response.json({ error: error.message }, { status: 422 });
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "请提供技术方案及至少一篇对比文献，公开号和上传文件各不超过 10 篇" }, { status: 400 });
    console.error("Direct report creation failed", error);
    return Response.json({ error: "未能创建报告，请检查文献后重试" }, { status: 500 });
  }
}
