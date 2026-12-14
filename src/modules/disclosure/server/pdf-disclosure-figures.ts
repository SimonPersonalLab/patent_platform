import type { PDFParse } from "pdf-parse";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { findFigureName, readFigureTitle, readStandaloneFigureNumber } from "../domain/figure-names";
import { imageSize } from "./images";
import { MAX_DISCLOSURE_IMAGES } from "../contracts";

type PageText = { num: number; text: string };
type ImportedFigure = {
  name: string;
  data: Buffer;
  mime: string;
  caption: string;
  sourceFigureNumber?: number;
};

const drawingsPage = /^[\t ]*(?:[A-Z]{2}\s*\d+[A-Z]\d?\s+)?说\s*明\s*书\s*附\s*图(?:\s+\d+\s*\/\s*\d+\s*页)?[\t \r]*$/im;
const figureLines = (text: string) => text.split(/[\r\n\t]+/).map(line => line.trim().replace(/^\[\d{4}\]\s*/, ""));

export async function extractPdfDisclosureFigures(
  parser: PDFParse,
  pages: PageText[],
  text: string,
  limit: number,
  existingFigureCount = 0,
) {
  const drawings = pages.filter(page => drawingsPage.test(page.text));
  // 公开专利的摘要页可能重复绘图，专利的正式图号以说明书附图页为准。
  const candidates = drawings.length ? drawings : pages.filter(page => !/^\s*[（(]57[）)]\s*摘要/m.test(page.text));
  const captionText = figureLines(text).join("\n");
  const images: ImportedFigure[] = [];
  const warnings: string[] = [];
  pages: for (const page of candidates) {
    assertOperationActive();
    const labels = [...new Set(figureLines(page.text).flatMap(line => {
      const number = readStandaloneFigureNumber(line) ?? readFigureTitle(line)?.number;
      return number === undefined ? [] : [number];
    }))];
    try {
      const [result] = (await parser.getImage({
        partial: [page.num], imageThreshold: 48, imageDataUrl: false, imageBuffer: true,
      })).pages;
      const resources = result?.images ?? [];
      if ((drawings.length || labels.length) && !resources.length) {
        warnings.push(`PDF 第 ${page.num} 页未提取到独立附图，请在技术方案中补传该页附图。`);
        continue;
      }
      const aligned = resources.length === labels.length && labels.every((label, index) => index === 0 || label > labels[index - 1]);
      if (labels.length && !aligned)
        warnings.push(`PDF 第 ${page.num} 页的图号与可提取图片无法一一对应，请核对图片和图名。`);
      for (const [index, resource] of resources.entries()) {
        const data = Buffer.from(resource.data);
        try {
          const { mime } = imageSize(data);
          if (images.length >= limit) {
            warnings.push(`每份交底书最多保存 ${MAX_DISCLOSURE_IMAGES} 张附图，超出剩余名额的 PDF 附图未导入。`);
            break pages;
          }
          const sourceFigureNumber = aligned ? labels[index] : undefined;
          images.push({
            name: `PDF附图-第${page.num}页-${index + 1}.${mime === "image/png" ? "png" : "jpg"}`,
            data, mime, sourceFigureNumber,
            caption: sourceFigureNumber === undefined ? "" : findFigureName(captionText, sourceFigureNumber),
          });
        } catch {
          warnings.push(`PDF 第 ${page.num} 页有图片格式或尺寸不受支持，请单独上传该图片。`);
        }
      }
    } catch (error) {
      assertOperationActive();
      recordProcessError("disclosure.pdf_extract_figures", error);
      warnings.push(`PDF 第 ${page.num} 页的附图提取失败，已保留正文，请单独上传该页附图。`);
    }
  }
  if (images.some((image, index) => image.sourceFigureNumber !== undefined && image.sourceFigureNumber !== existingFigureCount + index + 1))
    warnings.push("部分 PDF 原图号与当前交底书图号不同，请核对正文引用。");
  return { images, warnings };
}
