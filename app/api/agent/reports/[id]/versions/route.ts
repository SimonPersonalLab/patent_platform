import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { getReportTask, listReportVersions } from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await context.params).id);
  if (!id.success) return Response.json({ error: "报告编号不正确" }, { status: 400 });
  const resourceId = await getAnonymousResourceId();
  if (!await getReportTask(resourceId, id.data)) return Response.json({ error: "报告任务不存在或已过期" }, { status: 404 });
  return Response.json({ versions: await listReportVersions(resourceId, id.data) });
}
