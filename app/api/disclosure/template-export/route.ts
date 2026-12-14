import { z } from "zod";
import { generateDisclosureDocumentFromTemplate } from "../../../../src/modules/disclosure/server/services/template-export/service";

export const dynamic = "force-dynamic";

const inputSchema = z.object({
  inventionName: z.string().trim().min(1),
  contactPerson: z.string().optional(),
  applicationType: z.string().optional(),
  technicalField: z.string().trim().min(1),
  techBackground: z.string().refine((value) => value.trim().length > 0),
  technicalSolution: z.string().refine((value) => value.trim().length > 0),
  beneficialEffects: z.string().optional(),
  protectionPoints: z.string().optional(),
});

export async function POST(request: Request) {
  const input = inputSchema.safeParse(await request.json().catch(() => undefined));
  if (!input.success)
    return Response.json({ error: "缺少必要信息或字段格式不正确" }, { status: 400 });

  try {
    const docxBuffer = await generateDisclosureDocumentFromTemplate(input.data);
    const encodedFilename = encodeURIComponent(
      `专利交底书-${input.data.inventionName}.docx`,
    );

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
