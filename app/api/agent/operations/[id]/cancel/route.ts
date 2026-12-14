import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { cancelOperation } from "@/infrastructure/operations/cancellation";
export const runtime = "nodejs";
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const id = z
    .string()
    .uuid()
    .safeParse((await params).id);
  if (!id.success)
    return Response.json({ error: "操作编号不正确" }, { status: 400 });
  await cancelOperation(await getAnonymousResourceId(), id.data);
  return Response.json({ cancelled: true });
}
