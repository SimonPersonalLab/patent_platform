import { z } from "zod";
import { generateReportDocumentFromTemplate } from "../../../../src/modules/report/server/services/template-export/service";

export const dynamic = "force-dynamic";

const inputSchema = z.object({
  proposalName: z.string().trim().min(1),
  ipcList: z.array(z.object({ code: z.string() })).default([]),
  generatedFormula: z.string().refine((value) => value.trim().length > 0),
  searchResults: z.array(z.object({
    id: z.string(),
    title: z.string(),
    applicant: z.string(),
    publicationNumber: z.string(),
    publicationDate: z.string(),
    relevance: z.number(),
    similarities: z.string(),
    differences: z.string(),
    category: z.enum(["X", "Y", "A", "REVIEW_REQUIRED"]),
  })).default([]),
  standardAdaptation: z.boolean().default(false),
  vehicleApplication: z.boolean().default(false),
  usageProspect: z.string().default(""),
  authorizationProspect: z.string().default(""),
  proposalGrade: z.string().default(""),
  conclusion: z.string().default(""),
});

export async function POST(request: Request) {
  const input = inputSchema.safeParse(await request.json().catch(() => undefined));
  if (!input.success)
    return Response.json({ error: "缺少必要信息或字段格式不正确" }, { status: 400 });

  try {
    const docxBuffer = await generateReportDocumentFromTemplate(input.data);
    const encodedFilename = encodeURIComponent(`${input.data.proposalName}.docx`);

    return new Response(new Uint8Array(docxBuffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodedFilename}`,
      },
    });
  } catch (error) {
    console.error("文档生成错误:", error);
    return new Response(JSON.stringify({ error: "文档生成失败" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
