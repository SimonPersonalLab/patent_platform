import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { workspaceDraftSchema } from "@/modules/report/domain/workspace-draft";
import { saveReportWorkspace } from "@/modules/report/server/task-service";

const requestSchema = z.object({
  conversationId: z.string().uuid(), revision: z.number().int().nonnegative(), draft: workspaceDraftSchema,
});

export async function PATCH(request: Request) {
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "工作区草稿格式不正确", fields: parsed.error.issues.map(issue => issue.path) }, { status: 400 });
  const { conversationId, revision, draft } = parsed.data;
  const saved = await saveReportWorkspace(await getAnonymousResourceId(), conversationId, revision, draft);
  if (!saved) return Response.json({ error: "记录已过期或在其他页面更新，请先保留修改再刷新。" }, { status: 409 });
  return Response.json({ revision: saved });
}
