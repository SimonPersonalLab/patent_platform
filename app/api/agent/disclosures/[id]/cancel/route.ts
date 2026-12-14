import { z } from "zod";
import { cancelOperation } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  cancelDisclosure,
  getDisclosureTask,
} from "@/modules/disclosure/server/task-service";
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
  // 仅撤销用户看到的那个操作，不能误取消另一窗口新发起的任务。
  const existing = await getDisclosureTask(owner, id.data);
  if (!existing) return Response.json({ error: "任务不存在" }, { status: 404 });
  if (existing.pending?.operationId === input.data.operationId) {
    await cancelOperation(owner, input.data.operationId);
    await cancelDisclosure(owner, id.data, input.data.operationId);
  }
  const task = await getDisclosureTask(owner, id.data);
  return task
    ? Response.json({ task })
    : Response.json({ error: "任务不存在" }, { status: 404 });
}
