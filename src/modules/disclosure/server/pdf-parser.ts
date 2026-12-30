import { recordProcessError } from "@/infrastructure/observability/process-trace";

export class PdfRuntimeError extends Error {
  constructor(cause: unknown) {
    super("PDF 解析服务暂时不可用，请稍后重试或改用文本。", { cause });
  }
}

// 仅 PDF 分支加载原生依赖。内容损坏、加密等文件错误仍由各入口按原规则处理。
export async function createPdfParser(data: Buffer) {
  const { PDFParse } = await import("pdf-parse").catch(error => {
    recordProcessError("upload.pdf_runtime", error);
    throw new PdfRuntimeError(error);
  });
  return new PDFParse({ data });
}
