import { timingSafeEqual } from "node:crypto";
import { ensureConversationStorage } from "@/modules/conversations/server/service";
import { cleanupExpiredReportConversations } from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 由部署环境的定时任务调用；缺少密钥时禁止运行。 */
export async function POST(request: Request) {
  const secret = process.env.REPORT_RETENTION_SECRET;
  const supplied = request.headers.get("authorization") || "";
  const expected = Buffer.from(secret ? `Bearer ${secret}` : "");
  const actual = Buffer.from(supplied);
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return Response.json({ error: "未授权" }, { status: 401 });
  await ensureConversationStorage();
  await cleanupExpiredReportConversations();
  return Response.json({ ok: true });
}
