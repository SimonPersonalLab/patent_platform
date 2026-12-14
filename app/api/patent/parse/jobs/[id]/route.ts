import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  getAnalysisJob,
  retryAnalysisJob,
  cancelAnalysisJob,
  scheduleAnalysisJob,
} from "@/modules/patents/server/analysis-jobs";
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  const owner = await getAnonymousResourceId();
  const job = await getAnalysisJob(owner, (await context.params).id);
  if (!job)
    return Response.json({ error: "任务不存在或已过期" }, { status: 404 });
  if (job.status === "queued") scheduleAnalysisJob(owner, job.id);
  return Response.json(
    { success: true, job },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(request: Request, context: Context) {
  const owner = await getAnonymousResourceId();
  const { id } = await context.params;
  let action: unknown;
  try {
    action = (await request.json()).action;
  } catch {
    return Response.json({ error: "参数格式错误" }, { status: 400 });
  }
  if (action !== "retry" && action !== "cancel")
    return Response.json({ error: "未知操作" }, { status: 400 });
  const job = await (action === "retry"
    ? retryAnalysisJob(owner, id)
    : cancelAnalysisJob(owner, id));
  return job
    ? Response.json({ success: true, job })
    : Response.json({ error: "任务不存在或已过期" }, { status: 404 });
}
