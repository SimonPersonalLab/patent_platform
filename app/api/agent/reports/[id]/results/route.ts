import { z } from "zod";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { getReportTask, searchRounds } from "@/modules/report/server/task-service";
import { resultPageSchema } from "@/modules/patent-search/contracts/exploration";
import { explorePatents, roundMembership } from "@/modules/patent-search/server/search/exploration";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

async function ownedTask({ params }: Context) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return null;
  return getReportTask(await getAnonymousResourceId(), id);
}
const missing = () => Response.json({ error: "检索记录不存在或已过期" }, { status: 404 });

export async function GET(_request: Request, context: Context) {
  const task = await ownedTask(context);
  if (!task) return missing();
  return Response.json({ rounds: await searchRounds(task.resourceId, task.conversationId) });
}

export async function POST(request: Request, context: Context) {
  const page = resultPageSchema.safeParse(await request.json().catch(() => null));
  if (!page.success) return Response.json({ error: "分页或筛选条件无效" }, { status: 400 });
  const task = await ownedTask(context);
  const saved = task?.state?.searchResult?.exploration;
  const strategy = task?.state?.manualSearch;
  if (!saved || !strategy?.exploration) return missing();
  try {
    let excludeRound;
    if (page.data.against) {
      const other = await getReportTask(task.resourceId, page.data.against);
      if (!other?.state?.manualSearch?.exploration || !other.state.searchResult?.exploration ||
          other.conversationId !== task.conversationId || other.id === task.id) return missing();
      excludeRound = roundMembership(other.state.manualSearch, other.state.searchResult.exploration);
    }
    const { searchResult } = await explorePatents(strategy, page.data, saved, { excludeRound });
    return Response.json({ items: searchResult.items, total: searchResult.total, next: searchResult.exploration.next });
  } catch {
    return Response.json({ error: "未能读取本页，请稍后重试" }, { status: 503 });
  }
}
