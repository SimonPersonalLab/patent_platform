import { z } from "zod";
import { generateReportDocumentFromTemplate } from "@/modules/report/server/services/template-export/service";
import { buildReportData } from "@/modules/report/domain/report-data";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { reportWorkflowContextSchema } from "@/modules/report/contracts";
import { getReportTask } from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await params).id);
    if (!task)
      return Response.json(
        { error: "报告任务不存在或已过期" },
        { status: 404 },
      );
    if (task.status !== "completed" || !task.state)
      return Response.json(
        { error: "报告尚未完成最终确认，暂不可导出" },
        { status: 409 },
      );

    const state = reportWorkflowContextSchema.parse(task.state);
    if (!state.evaluation || !state.conclusion)
      return Response.json({ error: "报告数据不完整" }, { status: 422 });

    const data = buildReportData(state);
    // 独立报告记录指定文献的范围，按公开号查询则记录筛选条件。两者都无需生成检索式。
    if (!data.generatedFormula.trim())
      return Response.json({ error: "报告缺少检索条件或指定文献范围" }, { status: 422 });
    const proposalName = data.proposalName;
    const buffer = await generateReportDocumentFromTemplate(data);
    const encodedFilename = encodeURIComponent(`${proposalName}.docx`);
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodedFilename}`,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError)
      return Response.json({ error: "报告数据格式不正确" }, { status: 422 });
    console.error("Export agent report failed", error);
    return Response.json({ error: "报告导出失败" }, { status: 500 });
  }
}
