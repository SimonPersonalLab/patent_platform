import { createHash } from "node:crypto";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import {
  recordProcessError,
  traceStage,
} from "@/infrastructure/observability/process-trace";
import { getVisionModelConfig } from "@/infrastructure/ai/vision-model-config";
import { replaceDocxMaterialTables, type DocxTableRenderer } from "../../material-docx-tables";
import { readDocxStructure } from "./docx-structure";
import {
  recognizeDisclosurePage,
  extractMultimodalDisclosure,
  disclosurePageSchema,
} from "./multimodal-parser";
import { describeVisualError } from "./visual-retry";

const imageCache = new Map<
  string,
  { expires: number; result: ReturnType<typeof disclosurePageSchema.parse> }
>();

const compact = (text: string) => text.normalize("NFKC").replace(/\s/g, "");

// 整页识别会重复原生文字。图示和仅出现在页面中的额外文字仍需保留。
function pageSupplements(
  blocks: Awaited<ReturnType<typeof extractMultimodalDisclosure>>["sourceBlocks"],
  nativeText: string,
  hasTables: boolean,
) {
  const original = compact(nativeText);
  return blocks.flatMap((block) => {
    if (block.origin === "native_text") {
      if (!hasTables) return [];
      const text = block.text.split(/\r?\n/).filter(line => !original.includes(compact(line))).join("\n");
      return text ? [{ ...block, text }] : [];
    }
    if (block.origin === "vision_observation") return [block];
    return original.includes(compact(block.text)) ? [] : [block];
  });
}

/** DOCX 普通文字、原生表格不经过 Office/PDF，也不依赖视觉模型配置。 */
export async function extractDirectDocx(
  input: { fileName: string; buffer: Buffer; cacheScope?: string },
  dependencies: {
    read?: typeof readDocxStructure;
    renderTable?: DocxTableRenderer;
    recognize?: typeof recognizeDisclosurePage;
    pages?: typeof extractMultimodalDisclosure;
  } = {},
) {
  const material = await traceStage("upload.docx_structure", () =>
    Promise.resolve((dependencies.read || readDocxStructure)(input.buffer, !!dependencies.renderTable)),
  );
  assertOperationActive();
  // 写作正文用附表标记定位，原始单元格、坐标和图示仍完整保存在 sourceBlocks。
  const tableText = dependencies.renderTable && replaceDocxMaterialTables(material, dependencies.renderTable);
  const nativeText = tableText ?? material.text;
  const warnings = [...material.warnings];
  const sourceLimitations = [
    "DOCX 正文及原生表格直接读取，来源按段落和单元格定位，不生成或推断页码。表格坐标及合并范围用于理解结构，不属于原文引用。",
  ];
  if (material.visualReasons.length) {
    // 浮动/组合形状无法可靠映射到页码时使用整页补充，不能仅凭 media 为空跳过。
    try {
      if (material.externalVisual)
        throw new Error(
          "文档包含外部视觉资源或外部格式对象，未自动访问或渲染这些资源",
        );
      const visual = await traceStage("upload.docx_visual_fallback", () =>
        (dependencies.pages || extractMultimodalDisclosure)({
          ...input,
          allowPartial: true,
        }),
      );
      if (visual.text.trim()) {
        const limits = [
          "DOCX 含复杂绘图或无法直接还原的对象，已使用页面补充识别；来源中已区分原生文字、视觉转录与图示描述。",
          ...visual.warnings.slice(0, 8),
        ];
        if (visual.warnings.length || tableText) {
          // 原生表格或不完整的页面识别都需保留直接读取的正文作为底稿。
          const extra = pageSupplements(visual.sourceBlocks, material.text, !!tableText);
          const sourceBlocks = [...material.sourceBlocks, ...extra];
          const text = [nativeText, ...extra.map(block => block.text)].filter(Boolean).join("\n\n");
          if (text.length > 120000)
            throw new Error("DOCX 正文及视觉补充超过12万字，请拆分后上传。");
          return {
            ...visual,
            text,
            sourceBlocks,
            warnings: [...warnings, ...visual.warnings],
            sourceLimitations: [...sourceLimitations, ...limits].slice(0, 10),
          };
        }
        return { ...visual, warnings, sourceLimitations: limits };
      }
      warnings.push(
        "DOCX 页面补充识别未返回可读内容，已保留直接读取的正文及表格；复杂视觉对象未完成识别。",
      );
    } catch (error) {
      assertOperationActive();
      recordProcessError("disclosure.docx_visual_fallback", error);
      warnings.push(
        `DOCX 正文及表格已保留，复杂视觉对象未完成补充识别：${describeVisualError(error)}。`,
      );
    }
    sourceLimitations.push(
      `尚未完整识别的视觉内容：${material.visualReasons.join("、")}。不得据此推断不存在附图或遗漏内容。`,
    );
    return {
      text: nativeText,
      sourceBlocks: material.sourceBlocks,
      warnings,
      sourceLimitations,
    };
  }
  const limit = Number(process.env.DISCLOSURE_DOCX_MAX_IMAGES || 40);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new Error("DISCLOSURE_DOCX_MAX_IMAGES 必须为1–200的整数。");
  if (material.images.length > limit)
    warnings.push(
      `DOCX 共${material.images.length}张引用图片，超过${limit}张的部分未识别。`,
    );
  const images = material.images.slice(0, limit);
  const results: (typeof material.sourceBlocks)[] = new Array(images.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, images.length) }, async () => {
      while (next < images.length) {
        const index = next++,
          image = images[index];
        assertOperationActive();
        try {
          const { default: sharp } = await import("sharp");
          const data = await sharp(image.data, { limitInputPixels: 40000000 })
            .flatten({ background: "#fff" })
            .jpeg({ quality: 88 })
            .toBuffer();
          const vision = getVisionModelConfig();
          const key = input.cacheScope
            ? createHash("sha256")
                .update(input.cacheScope)
                .update(`docx-image-v1:${vision.model}:${vision.baseURL}`)
                .update(data)
                .digest("hex")
            : "";
          const cached = key && imageCache.get(key);
          const result =
            cached && cached.expires > Date.now()
              ? structuredClone(cached.result)
              : await traceStage(
                  "upload.recognize_docx_image",
                  async () =>
                    disclosurePageSchema.parse(
                      await (dependencies.recognize || recognizeDisclosurePage)(
                        {
                          page: index + 1,
                          label: `${image.name}，引用位置：${image.locator}（不是原文页码）`,
                          data,
                          mime: "image/jpeg",
                        },
                      ),
                    ),
                  { image: index + 1 },
                );
          assertOperationActive();
          if (result.unreadable || !result.blocks.length)
            warnings.push(
              `${image.name}识别内容为空或含无法辨认文字，需补充核对。`,
            );
          else if (key) {
            for (const [id, entry] of imageCache)
              if (entry.expires < Date.now()) imageCache.delete(id);
            if (imageCache.size >= 100)
              imageCache.delete(imageCache.keys().next().value!);
            imageCache.set(key, {
              expires: Date.now() + 10 * 60 * 1000,
              result: structuredClone(result),
            });
          }
          results[index] = result.blocks.map((block, i) => ({
            id: `DOCX-I${index + 1}-${i + 1}`,
            text:
              block.kind === "figure"
                ? `【${image.name}多模态识别描述，非原文逐字转录】\n${block.text}`
                : block.text,
            locator: `${image.name}，引用位置：${image.locator}`,
            origin:
              block.kind === "figure"
                ? "vision_observation"
                : "vision_transcription",
          }));
        } catch (error) {
          assertOperationActive();
          recordProcessError("disclosure.docx_image", error);
          warnings.push(
            `${image.name}未完成识别：${describeVisualError(error)}；正文和表格已保留。`,
          );
          results[index] = [];
        }
      }
    }),
  );
  const extra = results.flat();
  const sourceBlocks = [...material.sourceBlocks, ...extra];
  const text = [nativeText, ...extra.map(block => block.text)].filter(Boolean).join("\n\n");
  if (text.length > 120000)
    throw new Error("DOCX 正文及附图识别文本超过12万字，请拆分后上传。");
  if (images.length)
    sourceLimitations.push(
      "行内图片按实际引用提取后单独识别；识别描述不作为逐字原文。图片原文页码未知。",
    );
  if (warnings.length)
    sourceLimitations.push(
      `有${warnings.length}项解析事项未完成或需核对；不得将未识别内容视为不存在。`,
      ...warnings.slice(0, 6),
    );
  return { text, sourceBlocks, warnings, sourceLimitations };
}
