import sharp from "sharp";
import { imageSize } from "../../images";

export class FigureInputError extends Error {}

/** 只生成送检副本。扫描白边时保留所有颜色通道和浅色标注，避免裁掉零散的引线或图号。 */
export async function prepareFigure(data: Buffer, mime: string) {
  try {
    if (imageSize(data).mime !== mime) throw new Error("mime");
    const { data: pixels, info } = await sharp(data, { limitInputPixels: 40000000, failOn: "warning" })
      .autoOrient()
      .flatten({ background: "white" })
      .toColourspace("srgb")
      .resize(2560, 2560, { fit: "inside", withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    let left = width,
      top = height,
      right = -1,
      bottom = -1,
      ink = 0,
      min = 255,
      max = 0;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += channels) {
        const darkest = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
        min = Math.min(min, darkest);
        max = Math.max(max, darkest);
        if (darkest >= 253) continue;
        ink++;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    if (!ink || (min === max && pixels.every((value, i) => value === pixels[i % channels])))
      throw new FigureInputError("图片为空白或纯色，请核对原图后重新上传。");
    const pad = Math.ceil(Math.max(width, height) * 0.025) + 4;
    left = Math.max(0, left - pad);
    top = Math.max(0, top - pad);
    const crop = {
      left,
      top,
      width: Math.min(width, right + pad + 1) - left,
      height: Math.min(height, bottom + pad + 1) - top,
    };
    const warning =
      Math.min(crop.width, crop.height) < 100 || max - min < 24
        ? "图片分辨率或对比度偏低，请人工确认小字和引线是否清晰。"
        : undefined;
    const lineArt = mime === "image/png" || ink < width * height * 0.45;
    const encode = async (compact: boolean) => {
      const edge = compact ? 1280 : lineArt ? 2304 : 1920;
      const pipeline = sharp(pixels, { raw: { width, height, channels } })
        .extract(crop)
        .resize(edge, edge, { fit: "inside", withoutEnlargement: true });
      if (lineArt && !compact) {
        const png = await pipeline.clone().png({ compressionLevel: 6 }).toBuffer();
        if (png.length <= 3 * 1024 * 1024) return "data:image/png;base64," + png.toString("base64");
      }
      const jpg = await pipeline
        .jpeg({ quality: compact ? 82 : 92, chromaSubsampling: "4:4:4" })
        .toBuffer();
      return "data:image/jpeg;base64," + jpg.toString("base64");
    };
    return { encode, warning, crop };
  } catch (error) {
    if (error instanceof FigureInputError) throw error;
    throw new FigureInputError(
      "图片损坏、格式不符或尺寸超限，请重新上传不超过 4000 万像素的 PNG 或 JPEG 图片。",
    );
  }
}
