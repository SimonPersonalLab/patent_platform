import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import {
  feedbackSchema,
  detectFeedbackImageType,
  MAX_FEEDBACK_IMAGES,
  MAX_FEEDBACK_IMAGE_BYTES,
  MAX_FEEDBACK_REQUEST_BYTES,
} from "@/modules/feedback/contracts";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { ensureMastraStore, mastraStore } from "@/infrastructure/database/mastra-store";

let ready: Promise<unknown> | undefined;

async function isDecodableImage(bytes: Buffer) {
  try {
    await sharp(bytes, { failOn: "warning", limitInputPixels: 40_000_000 })
      .resize(1, 1, { fit: "inside", fastShrinkOnLoad: false })
      .raw()
      .toBuffer();
    return true;
  } catch {
    return false;
  }
}

// Limit the actual bytes read, including requests without Content-Length.
async function readLimitedForm(request: Request) {
  if (
    Number(request.headers.get("content-length")) > MAX_FEEDBACK_REQUEST_BYTES
  )
    throw new Error("too-large");
  if (!request.body) throw new Error("empty-body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_FEEDBACK_REQUEST_BYTES) {
        await reader.cancel();
        throw new Error("too-large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Request(request.url, {
    method: "POST",
    headers: { "content-type": request.headers.get("content-type") || "" },
    body: Buffer.concat(chunks),
  }).formData();
}

export async function submitFeedback(request: Request) {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  // Next.js may normalize the internal URL to localhost. The browser sends
  // the actual access address in Host, including the chosen offline port.
  const host = request.headers.get("host") || requestUrl.host;
  const protocol = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || requestUrl.protocol.slice(0, -1);
  if (origin && origin !== `${protocol}://${host}`) {
    return NextResponse.json(
      { error: "请从平台页面提交反馈" },
      { status: 403 },
    );
  }
  let form: FormData;
  try {
    form = await readLimitedForm(request);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too-large";
    return NextResponse.json(
      {
        error: tooLarge
          ? "图片总量过大，每次最多 3 张、每张 5 MB"
          : "提交内容格式不正确",
      },
      { status: tooLarge ? 413 : 400 },
    );
  }
  const input = feedbackSchema.safeParse(
    Object.fromEntries(
      ["category", "content", "page", "module"].map((key) => [
        key,
        form.get(key),
      ]),
    ),
  );
  if (!input.success)
    return NextResponse.json(
      { error: "请检查反馈类型及描述（5—5000 字）" },
      { status: 400 },
    );
  const files = form.getAll("images");
  if (files.length > MAX_FEEDBACK_IMAGES)
    return NextResponse.json({ error: "最多上传 3 张图片" }, { status: 400 });
  const images = [];
  for (const file of files) {
    if (
      typeof file === "string" ||
      !file.size ||
      file.size > MAX_FEEDBACK_IMAGE_BYTES
    )
      return NextResponse.json(
        { error: "每张图片须为 1 字节至 5 MB" },
        { status: 400 },
      );
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = detectFeedbackImageType(bytes);
    if (!mime || mime !== file.type || !(await isDecodableImage(bytes))) {
      return NextResponse.json(
        { error: "只支持有效的 PNG、JPG 或 WebP 图片" },
        { status: 400 },
      );
    }
    images.push({
      id: randomUUID(),
      name: file.name.replace(/[\x00-\x1f/\\]/g, "_").slice(0, 200),
      mime,
      size: bytes.length,
      data: bytes.toString("base64"),
    });
  }
  try {
    await ensureMastraStore();
    if (!ready) {
      ready = mastraStore.db
        .none(
          `
        CREATE TABLE IF NOT EXISTS mastra_agent.user_feedback (
          id UUID PRIMARY KEY, resource_id TEXT NOT NULL, category TEXT NOT NULL,
          content TEXT NOT NULL, page TEXT NOT NULL, module TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS mastra_agent.user_feedback_images (
          id UUID PRIMARY KEY,
          feedback_id UUID NOT NULL REFERENCES mastra_agent.user_feedback(id) ON DELETE CASCADE,
          filename TEXT NOT NULL, mime_type TEXT NOT NULL,
          byte_size INTEGER NOT NULL, image_data BYTEA NOT NULL
        );
        CREATE INDEX IF NOT EXISTS user_feedback_images_feedback_idx ON mastra_agent.user_feedback_images(feedback_id);
      `,
        )
        .catch((error: unknown) => {
          ready = undefined;
          throw error;
        });
    }
    await ready;
    const id = randomUUID();
    const { category, content, page, module } = input.data;
    // A single statement makes the feedback and every image atomic.
    await mastraStore.db.none(
      `
      WITH saved AS (
        INSERT INTO mastra_agent.user_feedback (id, resource_id, category, content, page, module)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id
      )
      INSERT INTO mastra_agent.user_feedback_images (id, feedback_id, filename, mime_type, byte_size, image_data)
      SELECT i.id::uuid, saved.id, i.name, i.mime, i.size, decode(i.data, 'base64')
      FROM saved CROSS JOIN jsonb_to_recordset($7::jsonb) AS i(id text, name text, mime text, size int, data text)
    `,
      [
        id,
        await getAnonymousResourceId(),
        category,
        content,
        page,
        module,
        JSON.stringify(images),
      ],
    );
    return NextResponse.json(
      { id, imageCount: images.length },
      { status: 201 },
    );
  } catch (error) {
    console.error("Feedback save failed", error);
    return NextResponse.json(
      { error: "反馈暂时无法保存，请稍后重试" },
      { status: 503 },
    );
  }
}
