import { loadPatentExport } from "@/modules/patents/server/export/load";
import { exportFilename } from "@/modules/patents/server/export/model";
import { renderPatentPdf } from "@/modules/patents/server/export/pdf";
import { renderPatentDocx } from "@/modules/patents/server/export/docx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    return Response.json({ error: "专利编号无效" }, { status: 400 });
  const format = new URL(request.url).searchParams.get("format") || "pdf";
  if (format !== "pdf" && format !== "docx")
    return Response.json(
      { error: "导出格式仅支持 PDF 和 Word" },
      { status: 400 },
    );
  try {
    const data = await loadPatentExport(id);
    if (!data) return Response.json({ error: "未找到该专利" }, { status: 404 });
    const buffer =
      format === "pdf" ? await renderPatentPdf(data) : renderPatentDocx(data);
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type":
          format === "pdf"
            ? "application/pdf"
            : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(exportFilename(data, format))}`,
        "Content-Length": String(buffer.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Patent-Export-Warnings": String(data.warnings.length),
      },
    });
  } catch (error) {
    console.error(
      "Patent document export failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    return Response.json(
      { error: "专利文档导出失败，请稍后重试" },
      { status: 500 },
    );
  }
}
