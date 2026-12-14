import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { randomUUID } from "crypto";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  parseUploadedPatentFile,
  UploadedPatentParseError,
} from "@/modules/patents/server/services/uploaded-patent/service";
import { getReportTask } from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const maxDuration = 3600;
export const dynamic = "force-dynamic";

async function handleCancellablePost(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const resourceId = await getAnonymousResourceId();
    const task = await getReportTask(resourceId, (await params).id);
    if (
      !task ||
      task.status !== "awaiting_approval" ||
      (task.pendingApproval?.kind !== "document-selection" &&
        task.pendingApproval?.kind !== "classification-review")
    )
      return Response.json({ error: "请在分类结果阶段补充专利文献" }, { status: 409 });
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File))
      return Response.json({ error: "请选择要上传的专利文献" }, { status: 400 });
    const reference = await parseUploadedPatentFile({
      id: randomUUID(),
      fileName: file.name,
      buffer: Buffer.from(await file.arrayBuffer()),
    });
    return Response.json({ reference });
  } catch (error) {
    if (error instanceof UploadedPatentParseError)
      return Response.json({ error: error.message }, { status: error.status });
    console.error("Parse uploaded patent reference failed", error);
    return Response.json({ error: "无法解析该专利文献" }, { status: 422 });
  }
}

export async function POST(...args: Parameters<typeof handleCancellablePost>) {
return cancellableRequest(args[0], await getAnonymousResourceId(), () => handleCancellablePost(...args));
}
