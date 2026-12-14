import { modelTimeout, slowModelProfile } from "@/infrastructure/ai/runtime-config";
import { compatibleModelFetch } from "@/infrastructure/ai/structured-output";
import { NextResponse } from "next/server";
import { ChatOpenAI } from "@langchain/openai";
import { searchPatents } from "@/modules/patent-search/server/services/patent-search/service";

export async function analyzePatentRequest(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const id = (await params).id;
    const result = await searchPatents({ id, limit: 1 });
    const patent = result.items.find((item) => item.id === id);
    if (!patent)
      return NextResponse.json({ error: "专利不存在" }, { status: 404 });
    const model = new ChatOpenAI({
      configuration: {
        baseURL: process.env.OPENAI_BASE_URL,
        fetch: compatibleModelFetch(undefined, { scope: "text", model: process.env.OPENAI_CHAT_MODEL, baseURL: process.env.OPENAI_BASE_URL }),
      },
      modelName: process.env.OPENAI_CHAT_MODEL,
      temperature: 0.2,
      timeout: modelTimeout("AI_TEXT_TIMEOUT_MS", 60_000, 300000),
      maxRetries: slowModelProfile() ? 0 : 1,
    });
    const response = await model.invoke(
      `仅根据下列专利标题、摘要与IPC，用中文输出“技术问题、核心方案、关键特征、有益效果、检索关键词”。不得推断权利要求、说明书或法律状态。开头写“基于摘要解析”。\n${JSON.stringify(patent)}`,
      { signal: request.signal },
    );
    return NextResponse.json({
      data: {
        content:
          typeof response.content === "string"
            ? response.content
            : String(response.content),
      },
    });
  } catch (error) {
    console.error("Patent analysis failed", error);
    return NextResponse.json(
      { error: "专利解析失败，请稍后重试" },
      { status: 500 },
    );
  }
}
