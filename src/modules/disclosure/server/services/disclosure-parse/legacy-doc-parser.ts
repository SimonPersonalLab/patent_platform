import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError, traceStage } from "@/infrastructure/observability/process-trace";
import { extractLegacyDocAssets } from "./legacy-doc-assets";
import { recognizeDisclosurePage } from "./multimodal-parser";
import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";

type Block = NonNullable<ParsedDisclosure["sourceBlocks"]>[number];

/** 正文与图片分别读取，任何情况下都不隐式启动 Word 或转换 PDF。 */
export async function extractDirectDoc(
  input: { buffer: Buffer },
  extractText: (buffer: Buffer) => Promise<string>,
  dependencies: { assets?: typeof extractLegacyDocAssets; recognize?: typeof recognizeDisclosurePage } = {},
) {
  const text = await traceStage("upload.doc_text", () => extractText(input.buffer));
  assertOperationActive();
  const warnings: string[] = [], sourceLimitations: string[] = ["DOC 正文及文本框直接读取；未生成页面，来源不包含页码。"];
  const sourceBlocks: Block[] = text.split(/\n+/).flatMap((line, index) => line.trim() ? [{ id: `DOC-T${String(index + 1).padStart(4, "0")}`, text: line.trim(), locator: `DOC提取文本段落${index + 1}（页码未知）`, origin: "native_text" }] : []);
  if (text.includes("\t")) {
    warnings.push("DOC 表格或制表符分隔文本已按提取顺序保留，合并单元格、行列标题归属及布局未可靠还原；请核对相关表格，不按相邻文本推断对应关系。");
    sourceLimitations.push("表格保留提取到的文字、换行和制表符，不推断无法还原的行列、合并单元格关系。");
  }
  const limit = Number(process.env.DISCLOSURE_DOC_MAX_IMAGES || 40);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("DISCLOSURE_DOC_MAX_IMAGES 必须为1–200的整数。");
  let assets: Awaited<ReturnType<typeof extractLegacyDocAssets>>;
  try { assets = await traceStage("upload.doc_assets", () => (dependencies.assets || extractLegacyDocAssets)(input.buffer)); }
  catch (error) {
    assertOperationActive(); recordProcessError("disclosure.doc_assets", error);
    warnings.push("DOC 正文已读取，但表格及附图资源检查未完成，不能确认附图是否完整；请单独提供相关图片，或选择整页识别。");
    return { text, sourceBlocks, warnings, sourceLimitations };
  }
  warnings.push(...assets.warnings);
  if (assets.images.length > limit) warnings.push(`DOC 含 ${assets.images.length} 张可读取图片，当前最多识别 ${limit} 张，剩余 ${assets.images.length - limit} 张未识别，请单独提供或调整 DISCLOSURE_DOC_MAX_IMAGES。`);
  const images = assets.images.slice(0, limit), failed: string[] = [];
  const results: Block[][] = new Array(images.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, images.length) }, async () => {
    while (next < images.length) {
      const index = next++, image = images[index];
      assertOperationActive();
      try {
        const { default: sharp } = await import("sharp");
        const data = await sharp(image.data, { limitInputPixels: 40000000 }).jpeg({ quality: 90 }).toBuffer();
        const result = await traceStage("upload.recognize_doc_image", () => (dependencies.recognize || recognizeDisclosurePage)({ page: index + 1, label: image.name, data, mime: "image/jpeg" }), { image: index + 1 });
        assertOperationActive();
        if (result.unreadable || !result.blocks.length) failed.push(image.name);
        results[index] = result.blocks.map((block, blockIndex) => ({ id: `DOC-I${index + 1}-${blockIndex + 1}`, text: block.kind === "figure" ? `【${image.name}多模态识别描述，非原文逐字转录】\n${block.text}` : block.text, locator: `${image.name}（原文页码及位置未定位）`, origin: block.kind === "figure" ? "vision_observation" : "vision_transcription" }));
      } catch (error) {
        assertOperationActive(); recordProcessError("disclosure.doc_image", error); failed.push(image.name); results[index] = [];
      }
    }
  }));
  sourceBlocks.push(...results.flat());
  if (failed.length) warnings.push(`DOC 正文已保留；${failed.join("、")}识别失败、为空或含无法辨认内容，请检查图片模型配置或单独提供清晰图片。`);
  if (images.length) sourceLimitations.push("内嵌图片单独识别，未恢复其在 Word 页面中的排版、裁切和与其他形状的组合；图示描述不是逐字原文。");
  assertOperationActive();
  const combined = [text, ...sourceBlocks.filter(block => block.origin !== "native_text").map(block => block.text)].join("\n\n");
  if (combined.length > 120000) throw new Error("DOC 正文及附图识别文本超过12万字，请拆分后上传。");
  return { text: combined, sourceBlocks, warnings, sourceLimitations };
}
