import { modelTimeout, auxiliaryModelTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { z } from "zod";
import { searchFormulaAgent } from "@/modules/patent-search/server/agents/search-formula-agent";
import { normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";
import { searchKeywordGroupsSchema } from "@/modules/patent-search/contracts/agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const inputSchema = z
  .object({
    keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(15),
  })
  .strict();
const outputSchema = z.object({
  keywordGroups: searchKeywordGroupsSchema.refine(
    (groups) => Array.isArray(groups),
    "缺少关键词分组",
  ),
});

/** 仅判断给定词语的可替代关系，不扩词、不查询专利、不写会话。 */
export async function POST(request: Request) {
  try {
    const { keywords } = inputSchema.parse(await request.json());
    if (keywords.length === 1)
      return Response.json({ keywordGroups: [{ keywords, operator: "AND" }] });
    const result = await searchFormulaAgent.generate(
      JSON.stringify({
        task: "仅对 selectedKeywords 进行语义分组。同义、近义、对译词或缩写放在同一个 OR 组；表达不同技术要素的词分开，组间由系统 AND。上下位关系、材料与其用途、部件与其功能不能当成同义词。禁止添加、替换、删除任何词，不推荐 IPC、不调用工具。",
        selectedKeywords: keywords,
      }),
      {
        structuredOutput: { schema: outputSchema },
        maxSteps: 1,
        abortSignal: AbortSignal.timeout(auxiliaryModelTimeoutMs()),
      },
    );
    const parsed = outputSchema.parse(result.object);
    return Response.json({
      keywordGroups: normalizeKeywordGroups(keywords, parsed.keywordGroups),
    });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json(
        { error: "关键词应为 1 至 15 个有效词语" },
        { status: 400 },
      );
    console.error(
      "Keyword grouping failed",
      error instanceof Error ? error.name : "Error",
    );
    return Response.json(
      { error: "关键词分组暂时失败，请稍后重试" },
      { status: 503 },
    );
  }
}
