import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { searchResumeSchema, patentSearchStrategySchema } from "@/modules/patent-search/contracts/agent";
import { getConversation, startApprovalStream } from "@/modules/conversations/server/service";
import { registerStreamOperation } from "@/infrastructure/operations/cancellation";
import { createApprovedSearch } from "@/modules/patent-search/server/search-approval";
import { createConfirmedPatentSearchStream, confirmedSearchHeaders } from "@/modules/patent-search/server/confirmed-search";

export const runtime = "nodejs";
export const maxDuration = 3600;
export const dynamic = "force-dynamic";
const requestSchema = z
  .object({
    conversationId: z.string().uuid(),
    runId: z.string().min(1),
    toolCallId: z.string().min(1),
    decision: z.enum(["approve", "edit-and-approve", "cancel"]),
    strategy: patentSearchStrategySchema.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.decision === "edit-and-approve" && !input.strategy) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["strategy"],
        message: "修改后确认必须提交完整检索策略",
      });
    }
  });

export async function POST(request: Request) {
  try {
    const input = requestSchema.parse(await request.json());
    const resourceId = await getAnonymousResourceId();
    const conversation = await getConversation(
      resourceId,
      input.conversationId,
    );
    if (!conversation || conversation.status !== "awaiting_approval")
      return NextResponse.json(
        { error: "没有待处理的检索确认" },
        { status: 404 },
      );
    const pending = conversation.pendingApproval as {
      runId?: string;
      toolCallId?: string;
    } | null;
    if (
      pending?.runId !== input.runId ||
      pending.toolCallId !== input.toolCallId
    )
      return NextResponse.json(
        { error: "确认请求与当前任务不匹配" },
        { status: 409 },
      );
    const resume = searchResumeSchema.parse({
      decision: input.decision === "cancel" ? "cancel" : "approve",
      strategy:
        input.decision === "edit-and-approve" ? input.strategy : undefined,
    });
    const strategy = resume.decision === "approve"
      ? createApprovedSearch(conversation.pendingApproval, resume.strategy).strategy
      : undefined;
    const requestedOperationId = request.headers.get("x-operation-id");
    if (requestedOperationId && !z.string().uuid().safeParse(requestedOperationId).success)
      return NextResponse.json({ error: "操作编号不正确" }, { status: 400 });
    const streamId = randomUUID();
    const operation = registerStreamOperation(resourceId, requestedOperationId || streamId, request.signal);
    const started = await startApprovalStream(resourceId, conversation.id, streamId, input.runId, input.toolCallId).catch((error) => { operation.finish(); throw error; });
    if (!started) {
      operation.finish();
      return NextResponse.json({ error: "确认请求已处理或状态已变化" }, { status: 409 });
    }
    if (strategy)
      return new Response(
        createConfirmedPatentSearchStream({ conversation, resourceId, strategy, streamId, operation }),
        { headers: confirmedSearchHeaders },
      );
    const { createAgentResponse, agentStreamHeaders } = await import("@/bootstrap/agent-runtime");
    return new Response(
      operation.run(() => createAgentResponse({ conversation, resourceId, mode: "search", resume, streamId, operation })),
      { headers: agentStreamHeaders },
    );
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return NextResponse.json(
        {
          error:
            error instanceof z.ZodError
              ? `确认参数不正确：${error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("；")}`
              : "确认参数不正确",
        },
        { status: 400 },
      );
    console.error("Agent approval failed", error);
    return NextResponse.json({ error: "确认处理失败" }, { status: 500 });
  }
}
