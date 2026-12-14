import { getPatentImages } from "@/modules/patents/server/repository";
import { readPatentImage } from "@/modules/patents/server/patent-image-storage";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; imageId: string }> },
) {
  const { id, imageId } = await params;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    return new Response("专利编号无效", { status: 400 });
  }
  try {
    const image = (await getPatentImages(id)).find(
      (item) => item.id === imageId,
    );
    if (!image) return new Response("未找到附图", { status: 404 });
    const object = await readPatentImage(image.oss_key);
    if (!object.Body) return new Response("未找到图片", { status: 404 });
    const type = object.ContentType || image.content_type;
    if (!/^image\/(jpeg|png|gif|webp|avif|bmp|tiff)(?:;|$)/i.test(type || "")) {
      return new Response("不支持的图片格式", { status: 415 });
    }
    return new Response(object.Body.transformToWebStream(), {
      headers: {
        "Content-Type": type,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    const missing = (error as { name?: string }).name === "NoSuchKey";
    console.error(
      "读取专利附图失败",
      error instanceof Error ? error.name : "UnknownError",
    );
    return new Response(missing ? "图片不存在" : "图片暂时无法读取", {
      status: missing ? 404 : 502,
    });
  }
}
