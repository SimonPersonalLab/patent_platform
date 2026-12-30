import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { assertOperationActive, operationSignal } from "@/infrastructure/operations/cancellation";
import { traceStage } from "@/infrastructure/observability/process-trace";
import { textOnlyPages } from "./text-only-pages";
import { createPdfParser } from "../../pdf-parser";

const execute = promisify(execFile);
const wordExport = `
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$app = $null; $document = $null; $oldUpdateLinks = $null
$inputPath = $env:PATENT_RENDER_INPUT
$falseArg = $false; $trueArg = $true; $emptyArg = ''; $dontSave = 0
try {
  $app = New-Object -ComObject Word.Application
  $app.Visible = $false
  $app.DisplayAlerts = 0
  $app.AutomationSecurity = 3
  $oldUpdateLinks = $app.Options.UpdateLinksAtOpen
  $app.Options.UpdateLinksAtOpen = $false
  $document = $app.Documents.Open([ref]$inputPath, [ref]$falseArg, [ref]$trueArg, [ref]$falseArg, [ref]$emptyArg, [ref]$emptyArg, [ref]$falseArg)
  $document.ExportAsFixedFormat($env:PATENT_RENDER_PDF, 17)
} finally {
  try {
    if ($null -ne $document) { try { $document.Close([ref]$dontSave) } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($document) } }
  } finally {
    if ($null -ne $app) {
      try { if ($null -ne $oldUpdateLinks) { $app.Options.UpdateLinksAtOpen = $oldUpdateLinks } }
      finally { try { $app.Quit([ref]$dontSave) } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } }
    }
  }
}
`;

async function officePdf(buffer: Buffer, extension: ".doc" | ".docx") {
  const directory = await mkdtemp(join(tmpdir(), "patent-disclosure-"));
  const input = join(directory, `input${extension}`), output = join(directory, "input.pdf");
  try {
    await writeFile(input, buffer);
    const mode = process.env.DISCLOSURE_OFFICE_CONVERTER || "auto";
    if (!["auto", "libreoffice", "word"].includes(mode)) throw new Error("DISCLOSURE_OFFICE_CONVERTER 只支持 auto、libreoffice、word。");
    const options = { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, signal: operationSignal() };
    let converted = false;
    if (mode !== "word") {
      try {
        await execute(process.env.LIBREOFFICE_PATH || "soffice", [
          `-env:UserInstallation=${pathToFileURL(join(directory, "profile")).href}`,
          "--headless", "--norestore", "--convert-to", "pdf", "--outdir", directory, input,
        ], options);
        await readFile(output); converted = true;
      } catch { assertOperationActive(); }
    }
    if (!converted && mode !== "libreoffice" && process.platform === "win32") {
      try {
        await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", wordExport], {
          ...options, env: { ...process.env, PATENT_RENDER_INPUT: input, PATENT_RENDER_PDF: output },
        });
        converted = true;
      } catch { assertOperationActive(); }
    }
    if (!converted) throw new Error("无法将 Word 文档转换为页面：请配置 LibreOffice（LIBREOFFICE_PATH），或在 Windows 安装 Microsoft Word；也可先导出为 PDF 上传。");
    return await readFile(output);
  } finally {
    // 只清理本次 mkdtemp 创建的目录，不接收用户提供的文件系统路径。
    if (dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("patent-disclosure-"))
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}

export type DisclosurePageImage = { page: number; data: Buffer; mime: "image/jpeg"; nativeText?: string; textOnly?: boolean; label?: string };

/** 渲染整页而非只提取内嵌位图，保留表格、矢量图和流程箭头。 */
export async function renderDisclosurePages(fileName: string, buffer: Buffer): Promise<DisclosurePageImage[]> {
  const pdf = /\.docx?$/i.test(fileName) ? await traceStage("upload.office_to_pdf", () => officePdf(buffer, /\.docx$/i.test(fileName) ? ".docx" : ".doc")) : buffer;
  if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("文件无法渲染为有效 PDF 页面，请检查文件是否损坏或加密。");
  const { default: sharp } = await import("sharp");
  const parser = await createPdfParser(pdf);
  try {
    const info = await parser.getInfo();
    const maxPages = Number(process.env.DISCLOSURE_VISION_MAX_PAGES || 40);
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 200) throw new Error("DISCLOSURE_VISION_MAX_PAGES 必须为 1–200 的整数。");
    if (!info.total || info.total > maxPages) throw new Error(`文档有 ${info.total} 页，当前多模态解析上限为 ${maxPages} 页，请拆分后上传。`);
    assertOperationActive();
    const [rendered, native] = await Promise.all([
      traceStage("upload.pdf_page_images", () => parser.getScreenshot({ first: info.total, desiredWidth: 1800, imageBuffer: true, imageDataUrl: false }), { pages: info.total }),
      traceStage("upload.pdf_native_text", () => parser.getText()).catch(() => null),
    ]);
    if (rendered.pages.length !== info.total || new Set(rendered.pages.map(page => page.pageNumber)).size !== info.total)
      throw new Error("文档部分页面渲染失败，请导出为 PDF 后重试。");
    const pureText = await traceStage("upload.detect_text_only_pages", () => textOnlyPages(pdf, (native?.pages || []).filter(page => page.text.trim().length >= 80 && !/[\uFFFD\u0000-\u0008]/u.test(page.text)).map(page => page.num)));
    const pages: DisclosurePageImage[] = [];
    for (const page of rendered.pages.sort((a, b) => a.pageNumber - b.pageNumber)) {
      assertOperationActive();
      if (!page.data?.length) throw new Error(`第 ${page.pageNumber} 页未生成可读图像。`);
      pages.push({ page: page.pageNumber, mime: "image/jpeg", data: await sharp(Buffer.from(page.data)).jpeg({ quality: 88 }).toBuffer(), nativeText: native?.getPageText(page.pageNumber)?.trim(), textOnly: pureText.has(page.pageNumber) });
    }
    return pages;
  } finally { await parser.destroy(); }
}
