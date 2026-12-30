import { fileIssue, referenceHeaderIssue } from "@/modules/report/domain/reference-input";
import { randomUUID } from "node:crypto";
import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { extractDisclosureMaterial } from "@/modules/disclosure/server/material-parser";
import { PdfRuntimeError } from "@/modules/disclosure/server/pdf-parser";
import { parseUploadedPatentFile, UploadedPatentParseError } from "@/modules/patents/server/services/uploaded-patent/service";
import { validateDisclosureUpload } from "@/modules/report/domain/disclosure-upload";

export const runtime = "nodejs";
export const maxDuration = 3600;

// 准备材料不创建会话，只有用户点生成时才启动报告。
export async function POST(request: Request) {
  const resourceId = await getAnonymousResourceId();
  return cancellableRequest(request, resourceId, async () => {
    try {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return Response.json({ error: "请选择文件" }, { status: 400 });
      if (form.get("role") === "solution") {
        const error = validateDisclosureUpload(file);
        if (error) return Response.json({ error }, { status: 400 });
        const text = /\.txt$/i.test(file.name) ? await file.text() : await extractDisclosureMaterial({
          fileName: file.name, buffer: Buffer.from(await file.arrayBuffer()), cacheScope: resourceId,
        });
        if (!text.trim() || text.trim().length > 50000)
          return Response.json({ error: "未读到有效方案或正文超过 50,000 字，请粘贴核心技术方案" }, { status: 422 });
        return Response.json({ technicalSolution: text.trim() });
      }
      const issue = fileIssue(file);
      if (issue) return Response.json({ error: issue }, { status: 400 });
      const buffer = Buffer.from(await file.arrayBuffer());
      const headerIssue = referenceHeaderIssue(file.name, buffer.subarray(0, 1024));
      if (headerIssue) return Response.json({ error: headerIssue }, { status: 422 });
      const reference = await parseUploadedPatentFile({
        id: randomUUID(), fileName: file.name, buffer, cacheScope: resourceId,
      });
      return Response.json({ reference });
    } catch (error) {
      if (error instanceof PdfRuntimeError)
        return Response.json({ error: error.message }, { status: 503 });
      if (error instanceof UploadedPatentParseError)
        return Response.json({ error: error.message }, { status: error.status });
      return Response.json({ error: "材料解析失败，请检查文件内容或改用文本" }, { status: 422 });
    }
  });
}
