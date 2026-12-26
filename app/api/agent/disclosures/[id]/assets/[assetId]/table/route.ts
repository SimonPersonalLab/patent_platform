import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { cancellableRequest, OperationCancelledError } from "@/infrastructure/operations/cancellation";
import { disclosureActionTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { getDisclosureAsset, getDisclosureTask } from "@/modules/disclosure/server/task-service";
import { disclosureError, uuid } from "@/modules/disclosure/server/http";
import { recognizeTable } from "@/modules/disclosure/server/services/image-detection/table";
import { FigureInputError } from "@/modules/disclosure/server/services/image-detection/prepare";
import { ImageDetectionError } from "@/modules/disclosure/server/services/image-detection/attempt";

export const runtime = "nodejs";
export const maxDuration = 610;

/** 仅返回校对草稿，不写入材料、章节或版本。 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; assetId: string }> },
) {
  const owner = await getAnonymousResourceId();
  return cancellableRequest(
    request,
    owner,
    async () => {
      try {
        const params = await context.params;
        const id = uuid.parse(params.id),
          imageId = uuid.parse(params.assetId);
        const task = await getDisclosureTask(owner, id);
        const asset =
          task?.state.images.some((item) => item.id === imageId) &&
          (await getDisclosureAsset(owner, id, imageId));
        if (!asset) return Response.json({ error: "图片不存在或已移除。" }, { status: 404 });
        return Response.json(await recognizeTable(imageId, asset), {
          headers: { "Cache-Control": "private, no-store" },
        });
      } catch (error) {
        if (error instanceof OperationCancelledError) throw error;
        if (error instanceof ImageDetectionError || error instanceof FigureInputError)
          return Response.json(
            { error: error.message },
            { status: error instanceof ImageDetectionError ? error.status : 422 },
          );
        return disclosureError(error);
      }
    },
    { timeoutMs: disclosureActionTimeoutMs("recognize-table") },
  );
}
