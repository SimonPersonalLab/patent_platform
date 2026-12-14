import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { z } from "zod";
import {
  MAX_PATENT_UPLOAD_BYTES,
  MAX_PATENT_MULTIPART_BYTES,
} from "@/modules/patents/contracts/upload-limits";
import {
  parsePatentContent,
  type PatentParseInput,
  patentParseRequestSchema,
  PatentModelResponseError,
  type PatentFigureInput,
  summarizePatentAnalyses,
} from "@/modules/patents/server/services/parse/service";
import { extractDisclosureMaterial } from "@/modules/disclosure/server/material-parser";
import { imageSize } from "@/modules/disclosure/server/images";
import { DisclosureParseInputError } from "@/modules/disclosure/server/services/disclosure-parse/service";

const MAX_DOCUMENTS = 10;
const MAX_FIGURES = 10;

export const runtime = "nodejs";
export const maxDuration = 300;

function isDocument(file: File) {
  return /\.(doc|docx|pdf)$/i.test(file.name);
}

function isFigure(file: File) {
  return /\.(png|jpe?g)$/i.test(file.name);
}

function toFigure(input: {
  name: string;
  mime: "image/png" | "image/jpeg";
  buffer: Buffer;
}): PatentFigureInput {
  return {
    name: input.name,
    mime: input.mime,
    dataUrl: `data:${input.mime};base64,${input.buffer.toString("base64")}`,
  };
}

function modelServiceStatus(error: unknown) {
  let current = error as
    | { status?: unknown; statusCode?: unknown; cause?: unknown }
    | undefined;
  for (let depth = 0; current && depth < 4; depth += 1) {
    const status = Number(current.status ?? current.statusCode);
    if (status >= 400 && status <= 599) return status;
    current = current.cause as typeof current;
  }
}

async function handleCancellablePost(request: Request) {
  let stage = "读取上传文件";
  let bodyTooLarge = false;
  try {
    const declaredLength = Number(request.headers.get("content-length"));
    if (declaredLength > MAX_PATENT_MULTIPART_BYTES)
      return Response.json(
        { error: "上传请求过大，全部文件合计不得超过 20MB" },
        { status: 413 },
      );
    if (!request.body)
      return Response.json({ error: "上传内容为空" }, { status: 400 });
    let received = 0;
    const body = request.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          received += chunk.byteLength;
          if (received > MAX_PATENT_MULTIPART_BYTES) {
            bodyTooLarge = true;
            throw new Error("上传请求过大");
          }
          controller.enqueue(chunk);
        },
      }),
    );
    // NextRequest 可能由 Next.js 的另一份 Request 实现创建，不能跨实现克隆私有状态。
    const boundedRequest = new Request(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      signal: request.signal,
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const formData = await boundedRequest.formData();
    const focusValue = formData.get("customFocus");
    if (
      focusValue !== null &&
      (typeof focusValue !== "string" || focusValue.length > 2000)
    )
      return Response.json(
        { error: "特性解析关注方向不得超过 2000 字" },
        { status: 400 },
      );
    const customFocus = typeof focusValue === "string" ? focusValue.trim() : "";
    const files = formData
      .getAll("files")
      .filter((value): value is File => value instanceof File);

    const documentFiles = files.filter(isDocument);
    const figureFiles = files.filter(isFigure);
    if (documentFiles.length + figureFiles.length !== files.length)
      return Response.json(
        { error: "仅支持 DOC、DOCX、PDF、PNG 或 JPEG 文件" },
        { status: 400 },
      );
    if (!files.length)
      return Response.json(
        { error: "请至少上传一份专利文献或一张专利图片" },
        { status: 400 },
      );
    if (documentFiles.length > MAX_DOCUMENTS)
      return Response.json(
        { error: `一次最多解析 ${MAX_DOCUMENTS} 份专利文献` },
        { status: 400 },
      );
    if (figureFiles.length > MAX_FIGURES)
      return Response.json(
        { error: `一次最多上传 ${MAX_FIGURES} 张图片` },
        { status: 400 },
      );

    for (const file of files) {
      if (!file.size)
        return Response.json(
          { error: `${file.name}：文件内容为空或尚未下载到本地，无法解析` },
          { status: 400 },
        );
      if (file.size > MAX_PATENT_UPLOAD_BYTES)
        return Response.json(
          {
            error: `${file.name}：单个文件不得超过 20MB`,
            detectedSizeBytes: file.size,
            limitBytes: MAX_PATENT_UPLOAD_BYTES,
          },
          { status: 413 },
        );
    }
    if (
      files.reduce((total, file) => total + file.size, 0) >
      MAX_PATENT_UPLOAD_BYTES
    )
      return Response.json(
        {
          error: "全部文件合计不得超过 20MB",
          limitBytes: MAX_PATENT_UPLOAD_BYTES,
        },
        { status: 413 },
      );
    if (documentFiles.length > 1 && figureFiles.length)
      return Response.json(
        {
          error:
            "多份专利文献请使用 DOCX 内嵌附图；补充上传的 PNG/JPEG 附图仅支持与单份文献联合解析",
        },
        { status: 400 },
      );

    const supplementalFigures = await Promise.all(
      figureFiles.map(async (file, index) => {
        const buffer = Buffer.from(await file.arrayBuffer());
        let mime: "image/png" | "image/jpeg";
        try {
          const detected = imageSize(buffer).mime;
          if (detected !== "image/png" && detected !== "image/jpeg")
            throw new Error();
          mime = detected;
        } catch {
          throw new Error(
            `上传文件 ${file.name} 不是有效的 PNG/JPEG 图片或图片尺寸过大`,
          );
        }
        return toFigure({
          name: documentFiles.length ? file.name : `第 ${index + 1} 张图片`,
          mime,
          buffer,
        });
      }),
    );
    if (request.headers.get("x-patent-background") === "true") {
      const { createAnalysisJob } =
        await import("@/modules/patents/server/analysis-jobs");
      const payloads = documentFiles.length
        ? await Promise.all(
            documentFiles.map(async (file) => ({
              name: file.name,
              document: Buffer.from(await file.arrayBuffer()).toString(
                "base64",
              ),
              figures: supplementalFigures,
            })),
          )
        : [
            {
              name:
                figureFiles.length === 1
                  ? figureFiles[0].name
                  : `${figureFiles[0].name}等${figureFiles.length}张图片`,
              figures: supplementalFigures,
            },
          ];
      const job = await createAnalysisJob(
        await getAnonymousResourceId(),
        payloads,
        customFocus,
      );
      return Response.json({ success: true, job }, { status: 202 });
    }
    const analyses = [];
    const summarySources: PatentParseInput[] = [];
    if (!documentFiles.length) {
      stage = "解析图片";
      const input = {
        bibliographicData: "",
        title: "",
        abstract: "",
        description: "",
        claims: "",
        drawings: "",
      };
      const { result, meta } = await parsePatentContent(
        input,
        supplementalFigures,
        { imageOnly: true, customFocus },
      );
      summarySources.push(input);
      const firstName = figureFiles[0].name.slice(0, 200);
      analyses.push({
        fileName:
          figureFiles.length === 1
            ? firstName
            : `${firstName} 等 ${figureFiles.length} 张图片`,
        result,
        meta,
      });
    }
    for (const file of documentFiles) {
      stage = `解析文献：${file.name}`;
      const buffer = Buffer.from(await file.arrayBuffer());
      const text = await extractDisclosureMaterial({
        fileName: file.name,
        buffer,
        cacheScope: await getAnonymousResourceId(),
      });
      const figures = supplementalFigures;
      const input = patentParseRequestSchema.parse({
        bibliographicData: `文件名：${file.name}`,
        title: "",
        abstract: "",
        description: text,
        claims: "",
        drawings: "",
      });
      const { result, meta } = await parsePatentContent(
        input,
        figures,
        customFocus ? { customFocus } : undefined,
      );
      summarySources.push(input);
      analyses.push({ fileName: file.name, result, meta });
    }

    stage = "生成多份专利汇总";
    return Response.json({
      success: true,
      data: {
        analyses,
        ...(analyses.length > 1
          ? {
              summary: await summarizePatentAnalyses(
                analyses,
                summarySources,
                customFocus,
              ),
            }
          : {}),
      },
    });
  } catch (error) {
    if (error instanceof DisclosureParseInputError)
      return Response.json({ error: error.message }, { status: error.status });
    if (bodyTooLarge)
      return Response.json(
        { error: "上传请求过大，全部文件合计不得超过 20MB" },
        { status: 413 },
      );
    if (error instanceof z.ZodError)
      return Response.json(
        { error: "文件中可读取的专利正文不足 80 字，请检查文件内容" },
        { status: 422 },
      );
    if (error instanceof PatentModelResponseError)
      return Response.json(
        {
          error: `${stage}时模型连续两次返回不符合要求的结构，未保存解析结果。请重新解析；若持续失败，请检查模型是否支持严格结构化输出`,
        },
        { status: 502 },
      );
    if (error instanceof Error && error.message.startsWith("PDF "))
      return Response.json({ error: error.message }, { status: 422 });
    if (
      error instanceof Error &&
      (error.message.startsWith("上传文件") ||
        error.message.startsWith("无法读取该 PDF"))
    )
      return Response.json({ error: error.message }, { status: 422 });
    const modelStatus = modelServiceStatus(error);
    if (modelStatus)
      return Response.json(
        {
          error: `${stage}时模型服务返回异常（HTTP ${modelStatus}）。请重新解析；若多次出现，请检查模型服务的图片输入与请求大小限制。`,
        },
        { status: modelStatus >= 500 ? 502 : 422 },
      );
    console.error("Patent file parse failed", error);
    return Response.json(
      { error: "专利文件解析失败，请检查文件内容或稍后重试" },
      { status: 500 },
    );
  }
}

export async function POST(...args: Parameters<typeof handleCancellablePost>) {
  return cancellableRequest(
    args[0],
    await getAnonymousResourceId(),
    () => handleCancellablePost(...args),
    { timeoutMs: 300_000 },
  );
}
