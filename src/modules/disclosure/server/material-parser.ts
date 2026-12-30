import { withPreparationBudget } from "@/modules/patent-search/server/preparation-budget";
import { documentTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { createPdfParser, PdfRuntimeError } from "./pdf-parser";
import { extractMultimodalDisclosure } from "./services/disclosure-parse/multimodal-parser";
import { extractNamedDocxImages } from "./docx-figures";
import { normalizePatentSpecification } from "../domain/patent-specification";
import { extractPdfDisclosureFigures } from "./pdf-disclosure-figures";
import { replaceDelimitedMaterialTables } from "../domain/material-tables";
import { disclosureTableText } from "../domain/disclosure-tables";
import { createMaterialTableCollector } from "./material-table-collector";
import type { DocxTableRenderer } from "./material-docx-tables";
import { DisclosureParseInputError } from "./services/disclosure-parse/service";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { AsyncLocalStorage } from 'node:async_hooks';
const writingPolicy=new AsyncLocalStorage<{onProgress:(completed:number,total:number)=>Promise<void>}>();
export function withWritingExtractionPolicy<T>(onProgress:(completed:number,total:number)=>Promise<void>,action:()=>Promise<T>) {return writingPolicy.run({onProgress},action);}

async function readDocument(input: { fileName: string; buffer: Buffer; cacheScope?: string }, renderTable?: DocxTableRenderer) {
  try {
    if (/\.docx?$/i.test(input.fileName)) {
      const direct = await withPreparationBudget(async () => /\.doc$/i.test(input.fileName)
        ? (await import("./services/disclosure-parse/legacy-doc-parser")).extractDirectDoc(input, (await import("./services/disclosure-parse/service")).extractLegacyDocText)
        : (await import("./services/disclosure-parse/docx-direct-parser")).extractDirectDocx(input, { renderTable }), documentTimeoutMs());
      return { ...direct, totalPages: undefined };
    }
    const policy=writingPolicy.getStore();
    return await withPreparationBudget(() => extractMultimodalDisclosure({...input,...(policy?{allowPartial:true,skipTextOnly:true}:{})},policy?{onProgress:policy.onProgress}:{}), documentTimeoutMs());
  } catch (error) {
    assertOperationActive();
    if (error instanceof PdfRuntimeError) throw error;
    throw new DisclosureParseInputError(error instanceof Error ? error.message : "文档多模态解析失败，请重试。", 422);
  }
}

export type PdfPageImage = {
  name: string;
  mime: "image/png" | "image/jpeg";
  data: Buffer;
};

export type PatentPdfMaterial = {
  text: string;
  visualInputs: PdfPageImage[];
  scanned: boolean;
};

function isPdf(buffer: Buffer) {
  return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

export async function extractPdfDisclosureText(buffer: Buffer) {
  return extractDisclosureMaterial({ fileName: "material.pdf", buffer });
}

export async function extractPdfDisclosureUpload(buffer: Buffer, imageLimit: number | undefined, existingFigureCount = 0, cacheScope?: string) {
  if (!isPdf(buffer)) throw new Error("上传文件不是有效的 PDF");
  const material = await extractDisclosureWritingMaterial({ fileName: "material.pdf", buffer, cacheScope });
  if (imageLimit === undefined) return { ...material, images: [], warnings: material.warnings };
  const parser = await createPdfParser(buffer);
  try {
    // 仅提取可编辑的附图资产；正文和表格已经由多模态模型读取。
    const info = await parser.getInfo();
    const originalPages=(await parser.getText()).pages;
    const figures = await extractPdfDisclosureFigures(parser,
      Array.from({ length: info.total }, (_, index) => ({ num: index + 1,
        // 原页页脚及图号用于定位附图页；不能让视觉摘要漏字导致整页图片不被导入。
        text: originalPages.find(page=>page.num===index+1)?.text.trim() || material.sourceBlocks.filter(block => block.page === index + 1).map(block => block.text).join("\n"),
      })), material.text, imageLimit, existingFigureCount);
    return { ...material, images: figures.images, warnings: [...material.warnings, ...figures.warnings] };
  } finally { await parser.destroy(); }
}

/** 兼容已有调用：全部页面经模型读取后，返回原页面图像供进一步分析。 */
export async function extractPdfPatentMaterial(buffer: Buffer, maxPages: number): Promise<PatentPdfMaterial> {
  const { renderDisclosurePages } = await import("./services/disclosure-parse/page-renderer");
  const pages = await renderDisclosurePages("patent.pdf", buffer);
  if (pages.length > maxPages) throw new Error(`文档有 ${pages.length} 页，当前解析上限为 ${maxPages} 页，请拆分后上传。`);
  const material = await extractMultimodalDisclosure({ fileName: "patent.pdf", buffer }, { render: async () => pages });
  return { text: material.text, scanned: pages.every(page => !page.nativeText?.trim()),
    visualInputs: pages.map(page => ({ name: `PDF第${page.page}页.jpg`, mime: page.mime, data: page.data })),
  };
}

export async function extractDisclosureMaterial(input: {
  fileName: string;
  buffer: Buffer;
  cacheScope?: string;
}) {
  if (!/\.(doc|docx|pdf)$/i.test(input.fileName))
    throw new Error("只支持 DOC、DOCX 或 PDF 文档材料");
  return (await readDocument(input)).text;
}

export async function extractDisclosureWritingMaterial(input: { fileName: string; buffer: Buffer; cacheScope?: string }) {
  const tables = createMaterialTableCollector();
  const material = await readDocument(input, tables.render);
  // 仅去掉整页转录与原生表格逐行逐列一致的副本。保留制表符和换行，避免把不同单元格拼成同一数值。
  const pageTables = new Set(tables.tables.length ? material.sourceBlocks
    .filter(block => block.page && block.origin === "vision_transcription")
    .map(block => block.text.trim()) : []);
  const signature = (text: string) => text.normalize().replace(/[^\S\n\t]/g, "");
  const nativeTables = new Set(pageTables.size ? tables.tables.map(table => signature(disclosureTableText(table))) : []);
  // 将模型转录的 Markdown 表格恢复为可编辑表格，正文保持模型读取结果。
  const markdown = material.text.replace(/((?:^\|[^\n]*\|[ \t]*\n)+^\|[^\n]*\|[ \t]*(?:\n|$))/gm, group => {
    const lines = group.trim().split("\n");
    if (lines.length < 3 || !/^\|[ :|\-]+\|$/.test(lines[1].trim())) return group;
    const text = lines.filter((_, index) => index !== 1).map(line => line.trim().slice(1, -1).split("|").map(cell => cell.trim()).join("\t")).join("\n");
    return pageTables.has(group.trim()) && nativeTables.has(signature(text)) ? "" : text + "\n";
  });
  const text = normalizePatentSpecification(replaceDelimitedMaterialTables(markdown, tables.render));
  return { ...material, text, tables: tables.tables };
}

/** DOCX 的 word/media 目录只接收可安全解析的 PNG/JPEG，其他嵌入对象忽略。 */
export function extractDocxImages(buffer: Buffer) {
  return extractNamedDocxImages(buffer);
}
