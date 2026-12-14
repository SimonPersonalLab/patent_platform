import { z } from "zod";
import { cancelOperation } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  getReportTask,
  cancelReportExecution,
} from "@/modules/report/server/task-service";
export const runtime = "nodejs";
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const owner = await getAnonymousResourceId();
  const id = z
    .string()
    .uuid()
    .safeParse((await params).id);
  const input = z
    .object({ operationId: z.string().uuid() })
    .safeParse(await request.json().catch(() => null));
  if (!id.success || !input.success)
    return Response.json({ error: "取消参数不正确" }, { status: 400 });
  const task = await getReportTask(owner, id.data);
  if (!task) return Response.json({ error: "报告不存在" }, { status: 404 });
  if (task.operationId === input.data.operationId && task.status === "active") {
    await cancelOperation(owner, input.data.operationId);
    await cancelReportExecution(owner, task.id, input.data.operationId);
  }
  return Response.json({ report: await getReportTask(owner, id.data) });
}
