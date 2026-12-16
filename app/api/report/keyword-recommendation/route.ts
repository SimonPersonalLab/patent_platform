import { NextRequest } from "next/server";
import { z } from "zod";
import { generateKeywords } from "@/modules/patent-search/server/services/keyword-recommendation/service";
import { rankExpansions } from "@/modules/patent-search/server/services/keyword-recommendation/evidence";

export const dynamic = "force-dynamic";
const input = z.object({
  coreKeyword: z.string().trim().min(1).max(100),
  desiredCount: z.number().int().min(1).max(30).default(5),
  featureText: z.string().trim().max(2000).optional(),
});

async function recommend(body: unknown, signal: AbortSignal) {
  const parsed = input.safeParse(body);
  if (!parsed.success) return Response.json({ error: "请检查核心关键词和推荐数量。" }, { status: 400 });
  const { coreKeyword, desiredCount, featureText } = parsed.data;
  try {
    const model = await generateKeywords(parsed.data).catch(() => undefined);
    const candidates = Object.entries(model || {}).flatMap(([relation, words]) =>
      words.map((term: string) => ({ term, relation })));
    const ranked = await rankExpansions([coreKeyword], featureText || "", candidates, signal);
    if (!model && !ranked.length) throw new Error();
    const groups: Record<string, string[]> = { similarTerms: [], coordinateTerms: [], upperConcepts: [],
      lowerConcepts: [], englishTerms: [], abbreviations: [], relatedTerms: [] };
    for (const { relation, term } of ranked) groups[relation === "RELATED" ? "relatedTerms" : relation].push(term);
    return Response.json({ success: true, data: {
      coreKeyword, desiredCount, groups, recommendations: ranked.slice(0, desiredCount).map(item => item.term),
      evidence: Object.fromEntries(ranked.map(item => [item.term, item.evidence])),
    } });
  } catch {
    return Response.json({ error: "关联词推荐暂不可用。" }, { status: signal.aborted ? 499 : 502 });
  }
}

export async function POST(request: NextRequest) {
  return recommend(await request.json().catch(() => null), request.signal);
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  return recommend({ coreKeyword: params.get("keyword"), desiredCount: Number(params.get("count") || 5) }, request.signal);
}
