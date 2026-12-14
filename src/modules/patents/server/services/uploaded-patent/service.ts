import { z } from "zod";

export const MAX_UPLOADED_PATENT_FILE_SIZE = 10 * 1024 * 1024;

export const uploadedPatentReferenceSchema = z.object({
  id: z.string().uuid(),
  source: z.literal("uploaded"),
  fileName: z.string().min(1).max(300),
  docNumber: z.string().min(1).max(300),
  title: z.string().min(1).max(500),
  pubDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional(),
  descriptionSectionRecognized: z.boolean().optional(),
  abstract: z.string().max(20_000),
  claims: z.string().max(80_000),
  description: z.string().max(120_000),
  drawings: z.string().max(40_000),
  availableSections: z.array(z.enum(["claims", "description", "drawings"])),
});

export type UploadedPatentReference = z.infer<
  typeof uploadedPatentReferenceSchema
>;

export class UploadedPatentParseError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 413 | 422,
  ) {
    super(message);
  }
}

const headings = [
  "摘要",
  "权利要求书",
  "权利要求",
  "说明书",
  "附图说明",
  "具体实施方式",
  "技术领域",
  "背景技术",
  "发明内容",
  "abstract",
  "claims?",
  "description",
  "drawings?",
];

function cleanText(value: string, limit: number) {
  return value.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit);
}

function sectionAfter(text: string, patterns: RegExp[], limit: number) {
  let start = -1;
  let headingEnd = -1;
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match && (start < 0 || match.index < start)) {
      start = match.index;
      headingEnd = match.index + match[0].length;
    }
  }
  if (start < 0) return "";
  const tail = text.slice(headingEnd);
  const next = new RegExp(`(?:^|\\n)\\s*(?:${headings.join("|")})\\s*(?:[:：]|\\n|$)`, "im").exec(tail);
  return cleanText(tail.slice(0, next?.index ?? tail.length), limit);
}

function inferTitle(text: string, fileName: string) {
  const explicit = /(?:发明名称|实用新型名称|外观设计名称|名称|title)[ \t]*(?:[:：]|\r?\n)\s*([^\n]{2,200})/i.exec(text)?.[1];
  if (explicit) return cleanText(explicit, 500);
  const namedFile = /^CN\s*\d{7,9}[A-Z]\d?[\s_－—-]+(.{2,})\.(?:docx?|pdf|txt)$/i.exec(fileName);
  if (namedFile) return cleanText(namedFile[1], 500);
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.length >= 2 && item.length <= 120 && !/^(摘要|abstract|权利要求|claims?|说明书|description)$/i.test(item));
  return line || fileName.replace(/\.(doc|docx|pdf|txt)$/i, "") || "用户上传专利文献";
}

export function splitUploadedPatentText(fileName: string, sourceText: string) {
  const text = cleanText(sourceText, 120_000);
  if (!text) throw new UploadedPatentParseError("未提取到可用于比对的专利文字内容", 422);
  const abstract = sectionAfter(text, [/^\s*摘要\s*[:：]?/im, /^\s*abstract\s*[:：]?/im], 20_000);
  const claims = sectionAfter(text, [/^\s*权利要求(?:书)?\s*[:：]?/im, /^\s*claims?\s*[:：]?/im], 80_000);
  const description = sectionAfter(text, [/^\s*说明书\s*[:：]?/im, /^\s*description\s*[:：]?/im], 120_000);
  const drawings = sectionAfter(text, [/^\s*附图说明\s*[:：]?/im, /^\s*drawings?\s*[:：]?/im], 40_000);
  return {
    title: inferTitle(text, fileName),
    abstract: abstract || cleanText(text, 20_000),
    claims,
    description: description || (claims ? "" : cleanText(text, 120_000)),
    drawings,
  };
}

export async function parseUploadedPatentFile(input: {
  id: string;
  cacheScope?: string;
  fileName: string;
  buffer: Buffer;
}): Promise<UploadedPatentReference> {
  const fileName = input.fileName.trim();
  if (!/\.(doc|docx|pdf|txt)$/i.test(fileName))
    throw new UploadedPatentParseError("仅支持 DOC、DOCX、PDF 或 TXT 格式的专利文献", 400);
  if (!input.buffer.length) throw new UploadedPatentParseError("上传文件不能为空", 400);
  if (input.buffer.length > MAX_UPLOADED_PATENT_FILE_SIZE)
    throw new UploadedPatentParseError("单篇专利文献不得超过 10MB", 413);

  let sourceText: string;
  if (/\.(doc|docx|pdf)$/i.test(fileName)) {
    const { extractDisclosureMaterial } = await import("@/modules/disclosure/server/material-parser");
    try {
      sourceText = await extractDisclosureMaterial({ fileName, buffer: input.buffer, cacheScope: input.cacheScope });
    } catch (error) {
      const { assertOperationActive } = await import("@/infrastructure/operations/cancellation");
      assertOperationActive();
      throw new UploadedPatentParseError(error instanceof Error ? error.message : "专利文献多模态解析失败", 422);
    }
  } else {
    sourceText = input.buffer.toString("utf8");
  }
  const sections = splitUploadedPatentText(fileName, sourceText);
  const publication = /(?<![A-Z0-9])CN\s*(\d{7,9})\s*([A-Z]\d?)(?![A-Z0-9])/i.exec(`${fileName}\n${sourceText}`);
  return uploadedPatentReferenceSchema.parse({
    id: input.id,
    source: "uploaded",
    fileName,
    docNumber: publication ? `CN${publication[1]}${publication[2].toUpperCase()}` : `用户上传：${fileName}`,
    descriptionSectionRecognized: /^\s*(?:说明书|description)\s*[:：]?/im.test(sourceText),
    ...sections,
    availableSections: [
      ...(sections.claims ? ["claims" as const] : []),
      ...(sections.description ? ["description" as const] : []),
      ...(sections.drawings ? ["drawings" as const] : []),
    ],
  });
}
