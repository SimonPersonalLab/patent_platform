import { z } from "zod";
import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { publicationIssue } from "@/modules/report/domain/reference-input";
import { MAX_SELECTED_PATENTS } from "@/modules/report/domain/search-conditions";
import { lookupPublications, ReportMaterialError } from "@/modules/report/server/direct-report";

export async function POST(request: Request) {
  return cancellableRequest(request, await getAnonymousResourceId(), async () => {
    const input = z.object({ numbers: z.array(z.string().trim().toUpperCase().max(40)).max(MAX_SELECTED_PATENTS) })
      .safeParse(await request.json().catch(() => null));
    if (!input.success) return Response.json({ error: "请检查公开号和文献数量" }, { status: 400 });
    const issue = publicationIssue(input.data.numbers);
    if (issue) return Response.json({ error: issue }, { status: 400 });
    try {
      return Response.json({ publications: await lookupPublications(input.data.numbers) });
    } catch (error) {
      if (error instanceof ReportMaterialError) return Response.json({ error: error.message }, { status: 422 });
      return Response.json({ error: "暂时无法查询专利库，请稍后重试" }, { status: 503 });
    }
  });
}
