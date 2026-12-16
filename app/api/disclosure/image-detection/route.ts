import { NextRequest, NextResponse } from "next/server";
import { detectImageProperties } from "../../../../src/modules/disclosure/server/services/image-detection/service";
import { ImageDetectionError } from "@/modules/disclosure/server/services/image-detection/attempt";
import { z } from "zod";

const requestSchema = z.object({
  imageUrl: z.string().min(1),
  caption: z.string().max(1000).optional(),
  technicalSolution: z.string().max(120000).optional(),
});

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { imageUrl, caption, technicalSolution } = requestSchema.parse(body);

    if (!imageUrl) {
      console.warn("缺少图片数据");
      return NextResponse.json(
        { error: "图片数据(imageUrl)是必需的" },
        { status: 400 },
      );
    }

    const result = await detectImageProperties({
      imageUrl,
      caption,
      technicalSolution,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ImageDetectionError)
      return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return NextResponse.json(
        { error: "请提供有效的图片数据及图文核验参数" },
        { status: 400 },
      );
    return NextResponse.json({ error: "服务器内部错误" }, { status: 500 });
  }
}
