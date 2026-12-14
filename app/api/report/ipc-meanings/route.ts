import { z } from "zod";
import { getIPCChineseMeanings } from "@/modules/patent-search/server/ipc/ipc-redis";
import { ipcDiagnosticMessage, ipcFailureCode } from "@/modules/patent-search/server/ipc/diagnostics";

export async function POST(request: Request) {
  try {
    const { codes } = z.object({ codes: z.array(z.string().trim().min(1).max(30)).max(20) }).parse(await request.json());
    return Response.json(await getIPCChineseMeanings(codes));
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "分类号格式不正确" }, { status: 400 });
    // 字典暂不可用时不回退到模型解释，避免将推荐理由当作分类含义。
    const code = ipcFailureCode(error, "redis");
    return Response.json({ error: ipcDiagnosticMessage(code), code }, { status: 503 });
  }
}
