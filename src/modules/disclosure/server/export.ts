import AdmZip from "adm-zip";
import { generateDisclosureDocumentFromTemplate } from "./services/template-export/service";
import { imageSize } from "./images";
import { prepareDisclosureFigures } from "./inline-figures";
import { escapeWordXml, exportLines } from "./word-layout";
import type { DisclosureState } from "../contracts";
import { figureCaption } from "../domain/figure-names";

function keywordParagraph(text: string, kind: "heading" | "term" | "definition", keepNext = false) {
  const heading = kind === "heading";
  const definition = kind === "definition";
  const size = heading ? 28 : 24;
  // 术语和首段释义同页，长释义可以自然跨页。技术符号按原文输出，不解读为 Markdown。
  return `<w:p><w:pPr>
    <w:keepNext w:val="${keepNext ? 1 : 0}"/><w:keepLines w:val="0"/><w:snapToGrid w:val="0"/>
    <w:spacing w:before="${heading ? 240 : definition ? 0 : 120}" w:after="0" w:line="300" w:lineRule="auto"/>
    <w:ind w:left="${definition ? 480 : 0}" w:firstLine="0"/><w:jc w:val="left"/>
  </w:pPr><w:r><w:rPr>
    <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${heading ? "黑体" : "宋体"}"/>
    ${definition ? "" : "<w:b/>"}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>
  </w:rPr><w:t xml:space="preserve">${escapeWordXml(text)}</w:t></w:r></w:p>`;
}

function keywordSection(keywords: DisclosureState["keywords"]) {
  const lines = (text: string) => exportLines(text.replace(/[\ufffe\uffff]/g, "")).filter(Boolean);
  const paragraphs: string[] = [];
  for (const { term, definition } of keywords ?? []) {
    const name = lines(term).join(" ");
    if (!name) continue;
    const meanings = lines(definition);
    paragraphs.push(keywordParagraph(name, "term", meanings.length > 0));
    for (const meaning of meanings) paragraphs.push(keywordParagraph(meaning, "definition"));
  }
  return paragraphs.length ? keywordParagraph("关键术语释义", "heading", true) + paragraphs.join("") : "";
}

export async function exportDisclosure(
  state: DisclosureState,
  assets: Array<{ data: Buffer; mime: string }>,
  _version: number,
) {
  if (assets.length !== state.images.length)
    throw new Error("附图不完整，无法导出");
  const layout = assets.length || state.tablePlacements?.length ? prepareDisclosureFigures(state) : undefined;
  const zip = new AdmZip(
    await generateDisclosureDocumentFromTemplate(
      layout?.sections || state.sections,
    ),
  );
  let document = zip.readAsText("word/document.xml");
  let rels = zip.readAsText("word/_rels/document.xml.rels");
  let types = zip.readAsText("[Content_Types].xml");
  const existingIds = Array.from(
    document.matchAll(/<wp:docPr[^>]*\bid="(\d+)"/g),
    (m) => Number(m[1]),
  );
  const firstId = Math.max(0, ...existingIds) + 1;
  const figures: string[] = [];
  assets.forEach((asset, index) => {
    const { width, height, mime } = imageSize(asset.data);
    const ext = mime === "image/png" ? "png" : "jpg",
      name = `disclosure-${index + 1}.${ext}`;
    let rid = `rIdDisclosure${index + 1}`;
    while (rels.includes(`Id="${rid}"`)) rid += "x";
    zip.addFile(`word/media/${name}`, asset.data);
    rels = rels.replace(
      "</Relationships>",
      `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/></Relationships>`,
    );
    types = types.replace(
      "</Types>",
      `<Override PartName="/word/media/${name}" ContentType="${mime}"/></Types>`,
    );
    // 高图限制为约14厘米，给正文和图题留出空间；保持比例且不放大小图。
    const scale = Math.min(5200000 / width, 5000000 / height, 9525),
      cx = Math.round(width * scale),
      cy = Math.round(height * scale);
    const figure: string[] = [];
    figure.push(
      `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${firstId + index}" name="图${index + 1}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${firstId + index}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
    );
    figure.push(
      `<w:p><w:r><w:t>${escapeWordXml(figureCaption(index,state.images[index].caption))}</w:t></w:r></w:p>`,
    );
    // 附图居中并与图题保持在同页，避免图题漂到下一页。
    figures.push(
      figure
        .map((paragraph, position) =>
          paragraph.replace(
            "<w:p>",
            `<w:p><w:pPr><w:keepNext w:val="${position === 0 ? "1" : "0"}"/><w:keepLines w:val="0"/><w:pageBreakBefore w:val="0"/><w:snapToGrid w:val="0"/><w:jc w:val="center"/><w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/></w:pPr>`,
          ),
        )
        .join(""),
    );
  });
  if (layout) document = layout.insert(document, figures);

  const keywords = keywordSection(state.keywords);
  const tableEnd = "</w:tbl>";
  const lastTable = document.lastIndexOf(tableEnd);
  if (keywords && lastTable >= 0) {
    const offset = lastTable + tableEnd.length;
    document = document.slice(0, offset) + keywords + document.slice(offset);
  }
  zip.addFile("word/document.xml", Buffer.from(document));
  zip.addFile("word/_rels/document.xml.rels", Buffer.from(rels));
  zip.addFile("[Content_Types].xml", Buffer.from(types));
  return zip.toBuffer();
}
