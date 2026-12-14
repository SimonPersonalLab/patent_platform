import AdmZip from "adm-zip";
import { findPatentImage, splitPatentImageText } from "../../domain/inline-patent-images";
import {
  parsePatentDisplayText,
  type PatentDisplayPart,
} from "../../domain/patent-display-text";
import {
  numberedDescription,
  plainPatentText,
  publicationType,
  type ExportImage,
  type PatentExportData,
} from "./model";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const esc = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
const run = (text: string, props = "") =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${text
    .split("\n")
    .map((line) => `<w:t xml:space="preserve">${esc(line)}</w:t>`)
    .join("<w:br/>")}</w:r>`;
function rich(text: string) {
  const render = (parts: PatentDisplayPart[], props = ""): string =>
    parts
      .map((part) =>
        typeof part === "string"
          ? run(part, props)
          : render(
              part.children,
              `<w:vertAlign w:val="${part.type === "sub" ? "subscript" : "superscript"}"/>`,
            ),
      )
      .join("");
  return render(parsePatentDisplayText(text));
}
function paragraph(
  text: string,
  options: {
    heading?: boolean;
    centered?: boolean;
    size?: number;
    style?: string;
  } = {},
) {
  return `<w:p><w:pPr>${options.style ? `<w:pStyle w:val="${options.style}"/>` : ""}${options.centered ? '<w:jc w:val="center"/>' : ""}${options.heading ? '<w:keepNext/><w:spacing w:before="180" w:after="80"/>' : '<w:spacing w:after="60" w:line="380" w:lineRule="exact"/>'}</w:pPr>${options.heading || options.size ? run(plainPatentText(text), `${options.heading ? "<w:b/>" : ""}${options.size ? `<w:sz w:val="${options.size * 2}"/>` : ""}`) : rich(text)}</w:p>`;
}

export function renderPatentDocx(data: PatentExportData): Buffer {
  const zip = new AdmZip();
  const rels: string[] = [];
  let imageId = 0;
  function image(image: ExportImage, maxWidth = 476, maxHeight = 300) {
    if (!image.data || !image.width || !image.height)
      return paragraph(`${image.label}（原始图像暂时无法读取）`, {
        centered: true,
      });
    const id = ++imageId;
    const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    const width = Math.round(image.width * scale * 12700),
      height = Math.round(image.height * scale * 12700);
    zip.addFile(`word/media/image${id}.png`, image.data);
    rels.push(
      `<Relationship Id="image${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`,
    );
    return `<w:p><w:pPr><w:jc w:val="center"/><w:keepNext/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${id}" name="${esc(image.label)}" descr="${esc(image.label)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="image${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>${paragraph(image.label, { centered: true })}`;
  }
  function table(left: string, right: string) {
    return `<w:tbl><w:tblPr><w:tblW w:w="9526" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => `<w:${side} w:val="nil"/>`).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="180" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4763"/><w:gridCol w:w="4763"/></w:tblGrid><w:tr>${[left, right].map((cell) => `<w:tc><w:tcPr><w:tcW w:w="4763" w:type="dxa"/><w:vAlign w:val="top"/></w:tcPr>${cell || "<w:p/>"}</w:tc>`).join("")}</w:tr></w:tbl>`;
  }
  const sections: { title: string; content: string }[] = [];
  const bibliography = [
    `(21) 申请号 ${data.applicationNumber || "未收录"}`,
    `(22) 申请日 ${data.applicationDate || "未收录"}`,
    ...data.applicants.flatMap((applicant, index) => [
      `${index ? "申请人" : "(71) 申请人"} ${applicant.name}`,
      ...(applicant.address ? [`地址 ${applicant.address}`] : []),
    ]),
    ...(data.inventors.length
      ? [`(72) 发明人 ${data.inventors.join("　")}`]
      : []),
  ];
  const abstractFigure = data.images.find(
    (item) => item.section === "abstract",
  );
  const coverImageXml = abstractFigure
    ? image(abstractFigure, 228, 300)
    : "<w:p/>";
  sections.push({
    title: "著录信息与摘要",
    content:
      paragraph("专利文献", { size: 12 }) +
      paragraph(`(12) ${publicationType(data.kind)}`, {
        centered: true,
        size: 17,
        style: "Title",
      }) +
      paragraph(data.number, { size: 12 }) +
      paragraph(`公开（公告）日 ${data.publicationDate || "未收录"}`) +
      table(
        bibliography.map((text) => paragraph(text, { size: 10.5 })).join(""),
        ["(51) Int.Cl.", ...data.ipcCodes]
          .map((text) => paragraph(text, { size: 10.5 }))
          .join(""),
      ) +
      paragraph(`(54) ${data.title}`, { heading: true, size: 12.5 }) +
      table(
        paragraph("(57) 摘要", { heading: true }) +
          paragraph(data.abstract || "数据库未提供摘要。"),
        coverImageXml,
      ),
  });
  sections.push({
    title: "权利要求书",
    content: (data.claims.length ? data.claims : ["数据库未提供权利要求书。"])
      .map((text) => paragraph(text))
      .join(""),
  });
  const description = numberedDescription(
    data.description.length
      ? data.description
      : [{ text: "数据库未提供说明书正文。" }],
  );
  const inline = data.images.filter((item) => item.section === "inline");
  const used = new Set<ExportImage>();
  sections.push({
    title: "说明书",
    content:
      paragraph(data.title, { centered: true, heading: true, size: 13 }) +
      description
        .map((item) => splitPatentImageText(item.text).map(part => {
          if (part.type === "text") return part.value.trim() ? paragraph(part.value, { heading: item.heading }) : "";
          const found = findPatentImage(part.value, inline, item => item.fileName);
          if (!found) return paragraph(`图片 ${part.value} 无法匹配`);
          used.add(found);
          return image(found);
        }).join(""))
        .join("") +
      (inline.some(item => !used.has(item))
        ? paragraph("正文图表", { heading: true }) +
          inline.filter(item => !used.has(item)).map((item) => image(item)).join("")
        : ""),
  });
  const drawings = data.images.filter((item) => item.section === "drawings");
  if (drawings.length)
    sections.push({
      title: "说明书附图",
      content: drawings.map((item) => image(item)).join(""),
    });
  const extra = data.images
    .filter((item) => item.section === "abstract")
    .slice(1);
  if (extra.length)
    sections.push({
      title: "摘要附图",
      content: extra.map((item) => image(item)).join(""),
    });
  function sectionProperties(index: number) {
    return `<w:sectPr><w:headerReference w:type="default" r:id="header${index}"/><w:footerReference w:type="default" r:id="footer"/><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1520" w:right="1100" w:bottom="1360" w:left="1280" w:header="600" w:footer="600"/></w:sectPr>`;
  }
  const body = sections
    .map(
      (section, index) =>
        section.content +
        (index < sections.length - 1
          ? `<w:p><w:pPr>${sectionProperties(index)}</w:pPr></w:p>`
          : sectionProperties(index)),
    )
    .join("");
  for (const [index, section] of sections.entries()) {
    const header =
      index === 0
        ? "<w:p/>"
        : `<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4763"/><w:tab w:val="right" w:pos="9526"/></w:tabs><w:pBdr><w:bottom w:val="single" w:sz="4" w:color="000000"/></w:pBdr></w:pPr>${run(data.number)}<w:r><w:tab/></w:r>${run(section.title)}<w:r><w:tab/></w:r><w:fldSimple w:instr="PAGE">${run("1")}</w:fldSimple>${run(" 页")}</w:p>`;
    zip.addFile(
      `word/header${index}.xml`,
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="${W}">${header}</w:hdr>`,
      ),
    );
    rels.push(
      `<Relationship Id="header${index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header${index}.xml"/>`,
    );
  }
  zip.addFile(
    "word/footer.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="${W}"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:fldSimple w:instr="PAGE">${run("1")}</w:fldSimple></w:p></w:ftr>`,
    ),
  );
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`,
    ),
  );
  zip.addFile(
    "word/styles.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="23"/><w:color w:val="000000"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:color w:val="000000"/></w:rPr></w:style></w:styles>`,
    ),
  );
  zip.addFile(
    "word/settings.xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="${W}"><w:updateFields w:val="true"/></w:settings>`,
    ),
  );
  rels.push(
    '<Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/>',
    '<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
  );
  zip.addFile(
    "word/_rels/document.xml.rels",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
    ),
  );
  zip.addFile(
    "_rels/.rels",
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
  );
  zip.addFile(
    "[Content_Types].xml",
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/footer.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>${sections.map((_section, index) => `<Override PartName="/word/header${index}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`).join("")}</Types>`,
    ),
  );
  return zip.toBuffer();
}
