import { NextRequest, NextResponse } from "next/server";
import { reviewForChapters } from "@/modules/disclosure/server/chapter-review";
import { chapterReviewDecision } from "@/modules/disclosure/domain/solution-findings";
import { streamProtectionPoints } from "../../../../src/modules/disclosure/server/services/pre-protection-point-generation/service";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { technicalBackground, technicalSolution, userDraft } = body;

    if (
      !technicalBackground ||
      typeof technicalSolution !== "string" ||
      !technicalSolution.trim() ||
      typeof userDraft !== "string" ||
      !userDraft.trim()
    ) {
      return NextResponse.json(
        { error: "请先提供技术关键点和保护点原稿、技术背景和核心技术方案" },
        { status: 400 },
      );
    }

    const review = await reviewForChapters(technicalSolution);
    const decision = chapterReviewDecision(review);
    if (!decision.ready)
      return NextResponse.json({ error: decision.message }, { status: "error" in review && review.retryable !== false ? 503 : 422 });
    const encoder = new TextEncoder();

    const stream = await streamProtectionPoints({
      technicalBackground,
      technicalSolution,
      userDraft,
    });

    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of stream) {
            if (chunk) {
              controller.enqueue(encoder.encode(chunk));
            }
          }
          controller.close();
        } catch (e) {
          controller.error(e);
        }
      },
    });

    return new Response(readable, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        ...(decision.message ? { "X-Solution-Completeness": "partial" } : {}),
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    console.error("预保护点生成 API 处理错误:", error);
    return NextResponse.json({ error: "服务器内部错误" }, { status: 500 });
  }
}
