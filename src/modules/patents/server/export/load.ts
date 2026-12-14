import sharp from "sharp";
import { getPatentComparisonMaterials, getPatentExportBibliography, getPatentImages } from "../repository";
import { searchPatents } from "../../../patent-search/server/services/patent-search/service";
import { readPatentImage } from "../patent-image-storage";
import { findPatentImage, splitPatentImageText } from "../../domain/inline-patent-images";
import {
  descriptionParagraphs,
  documentNumber,
  splitExportClaims,
  storedText,
  type PatentExportData,
  type ExportImage,
} from "./model";

export async function loadPatentExport(
  id: string,
): Promise<PatentExportData | null> {
  const [result, materials, bibliography, images] = await Promise.all([
    searchPatents({ id, limit: 1, includeTotal: false }),
    getPatentComparisonMaterials([id]),
    getPatentExportBibliography(id),
    getPatentImages(id),
  ]);
  const patent = result.items[0];
  if (!patent) return null;
  const warnings: string[] = [];
  const exportedImages: ExportImage[] = [];
  let totalImageBytes = 0;
  const imageDeadline = Date.now() + 30000;
  const material = materials.get(id);
  const description = descriptionParagraphs(material?.description || "", material?.drawings || "");
  const referenced = new Set(description.flatMap(p => splitPatentImageText(p.text).flatMap(part => {
    if (part.type !== "image") return [];
    const match = findPatentImage(part.value, images.filter(i => !i.is_abstract && i.image_role !== "abstract"), i => i.file_name);
    return match ? [match.id] : [];
  })));
  // 顺序读取图片，避免导出时同时将所有大图解码进内存。
  for (const [index, image] of images.entries()) {
    const section =
      image.is_abstract || image.image_role === "abstract"
        ? "abstract"
        : image.image_role === "inline" || referenced.has(image.id)
          ? "inline"
          : "drawings";
    const label =
      image.figure_label ||
      `${section === "abstract" ? "摘要附图" : "图"}${index + 1}`;
    try {
      const remaining = imageDeadline - Date.now();
      if (remaining <= 0) throw new Error("image export timed out");
      const object = await readPatentImage(
        image.oss_key,
        AbortSignal.timeout(Math.min(8000, remaining)),
      );
      if (!object.Body) throw new Error("empty image");
      if ((object.ContentLength || 0) > 24 * 1024 * 1024)
        throw new Error("image too large");
      const buffer = await object.Body.transformToByteArray();
      totalImageBytes += buffer.byteLength;
      if (totalImageBytes > 96 * 1024 * 1024)
        throw new Error("document images too large");
      const normalized = await sharp(buffer, { limitInputPixels: 50000000 })
        .rotate(image.display_rotation || undefined)
        .resize({
          width: 2400,
          height: 3200,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png()
        .toBuffer({ resolveWithObject: true });
      exportedImages.push({
        fileName: image.file_name,
        label,
        section,
        data: normalized.data,
        width: normalized.info.width,
        height: normalized.info.height,
      });
    } catch {
      warnings.push(`${label}暂时无法读取`);
      exportedImages.push({ fileName: image.file_name, label, section, missing: true });
    }
  }
  return {
    id,
    number: documentNumber(bibliography.country, patent.docNumber, patent.kind),
    kind: patent.kind,
    title: storedText(patent.title),
    applicationNumber: bibliography.applicationNumber,
    applicationDate: patent.appDate,
    publicationDate: patent.pubDate,
    applicants: bibliography.applicants.length
      ? bibliography.applicants
      : patent.applicant
        ? [{ name: patent.applicant }]
        : [],
    inventors: bibliography.inventors,
    ipcCodes: patent.ipcCodes,
    abstract: storedText(patent.abstract),
    claims: splitExportClaims(material?.claims || ""),
    description,
    images: exportedImages,
    warnings,
  };
}
