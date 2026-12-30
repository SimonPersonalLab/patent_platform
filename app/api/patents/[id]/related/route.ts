import { z } from "zod";
import { relatedPatents } from "@/modules/patents/server/related-patents";

export const runtime = "nodejs";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await context.params).id);
  if (!id.success) return Response.json({ error: "文献编号无效" }, { status: 400 });
  try {
    return Response.json(await relatedPatents(id.data));
  } catch {
    return Response.json({ error: "当前数据库暂时无法提供关联文献" }, { status: 503 });
  }
}
