import { NextResponse } from "next/server";
import { z } from "zod";
import { generateFormula, streamFormula } from "../../../../src/modules/patent-search/server/services/search-formula-generation/service";

export const dynamic = "force-dynamic";

const inputSchema = z.object({
  keywords: z.array(z.string().trim().min(1)).min(1),
  ipcCodes: z.array(z.string().trim().min(1)).default([]),
  outputFormat: z.enum(["format1", "format2"]).default("format1"),
  stream: z.boolean().default(false),
});

export async function POST(request: Request) {
  const input = inputSchema.safeParse(await request.json().catch(() => undefined));
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    const messages = {
      keywords: "keywords 必须包含至少一个非空字符串",
      ipcCodes: "ipcCodes 必须是非空字符串组成的数组",
      outputFormat: "outputFormat 必须是 'format1' 或 'format2'",
      stream: "stream 必须是布尔值",
    };
    return NextResponse.json(
      { error: typeof field === "string" && Object.hasOwn(messages, field)
          ? messages[field as keyof typeof messages]
          : "请求格式不正确" },
      { status: 400 },
    );
  }
  const { stream, ...params } = input.data;
  try {
    if (stream) {
      const result = await streamFormula(params);

      const encoder = new TextEncoder();
      const streamResponse = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of result.stream) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "formula", content: chunk })}\n\n`,
                ),
              );
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      });

      return new Response(streamResponse, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    } else {
      const result = await generateFormula(params);
      return NextResponse.json(result);
    }
  } catch (error) {
    console.error("检索式生成API错误:", error);
    return NextResponse.json({ error: "检索式生成失败" }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({
    message: "专利检索式生成 API",
    endpoints: {
      POST: "/api/report/search-formula-generation",
      description: "根据Incopat标准生成专利检索式",
      parameters: {
        keywords: "关键词列表（数组）",
        ipcCodes: "IPC/CPC分类号列表（数组）",
        outputFormat:
          "输出格式：'format1'（关键词+IPC/CPC）或 'format2'（仅关键词）（可选，默认'format1'）",
        stream: "是否使用流式输出（布尔值，可选）",
      },
      response: {
        formula: "生成的检索式",
      },
      formatDescription: {
        format1: "包含关键词和IPC/CPC分类号的检索式",
        format2: "仅包含关键词的检索式",
      },
    },
  });
}
