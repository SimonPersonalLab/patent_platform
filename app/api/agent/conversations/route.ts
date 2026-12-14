import { NextResponse } from "next/server";
import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { conversationTypeSchema } from "@/modules/conversations/contracts";
import {
  createConversation,
  getConversation,
  listConversations,
} from "@/modules/conversations/server/service";
import { listDisclosureTasks } from "@/modules/disclosure/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const requestedId = params.get("id");
    if (requestedId !== null && !z.string().uuid().safeParse(requestedId).success)
      return NextResponse.json({ error: "对话编号不正确" }, { status: 400 });
    const type = conversationTypeSchema.safeParse(
      params.get("type") || undefined,
    );
    if (!type.success && params.has("type"))
      return NextResponse.json({ error: "对话类型不正确" }, { status: 400 });
    const resourceId = await getAnonymousResourceId();
    const current = requestedId
      ? await getConversation(resourceId, requestedId)
      : undefined;
    if (requestedId && !current)
      return NextResponse.json({ error: "对话不存在" }, { status: 404 });
    const items = requestedId
      ? (current && (!type.success || current.type === type.data) ? [current] : [])
      : await listConversations(resourceId, type.success ? type.data : undefined, {
          summary: params.get("summary") === "1",
        });
    const disclosureIds = items
      .filter((item) => item.type === "disclosure")
      .map((item) => item.id);
    const titles = new Map(
      disclosureIds.length
        ? (await listDisclosureTasks(resourceId, disclosureIds)).map((task) => [
            task.conversationId,
            task.title,
          ])
        : [],
    );
    return NextResponse.json({
      items: items.map((item) => ({
        ...item,
        title: titles.get(item.id) ?? item.title,
      })),
    });
  } catch (error) {
    console.error("Conversation list failed", error);
    return NextResponse.json({ error: "读取对话历史失败" }, { status: 500 });
  }
}

const createSchema = z.object({
  type: conversationTypeSchema.default("qa"),
  title: z.string().trim().min(1).max(80).default("新对话"),
});
export async function POST(request: Request) {
  try {
    const input = createSchema.parse(await request.json());
    return NextResponse.json(
      await createConversation(
        await getAnonymousResourceId(),
        input.type,
        input.title,
      ),
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return NextResponse.json({ error: "创建参数不正确" }, { status: 400 });
    return NextResponse.json({ error: "创建对话失败" }, { status: 500 });
  }
}
