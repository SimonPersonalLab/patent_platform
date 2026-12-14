import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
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

const WIDTH = 595.276,
  HEIGHT = 841.89,
  LEFT = 64,
  RIGHT = 55,
  BOTTOM = 68,
  TOP = 762;
const BODY_WIDTH = WIDTH - LEFT - RIGHT;
type Glyph = { text: string; size: number; rise: number; width: number };
type Group = { title: string; pages: PDFPage[]; page: PDFPage; y: number };
let fontBytes: Promise<Buffer> | undefined;

function glyphs(text: string, font: PDFFont, size: number): Glyph[] {
  const output: Glyph[] = [];
  const walk = (parts: PatentDisplayPart[], scale = 1, rise = 0) => {
    for (const part of parts) {
      if (typeof part === "string")
        for (const character of part) {
          if (character === "\r") continue;
          output.push({
            text: character,
            size: size * scale,
            rise,
            width:
              character === "\n"
                ? 0
                : font.widthOfTextAtSize(character, size * scale),
          });
        }
      else
        walk(
          part.children,
          scale * 0.72,
          rise + (part.type === "sub" ? -size * 0.2 : size * 0.35),
        );
    }
  };
  walk(parsePatentDisplayText(text));
  return output;
}

function wrapped(
  text: string,
  font: PDFFont,
  size: number,
  width: number,
): Glyph[][] {
  const lines: Glyph[][] = [];
  let line: Glyph[] = [],
    used = 0;
  for (const glyph of glyphs(text, font, size)) {
    if (glyph.text === "\n") {
      lines.push(line);
      line = [];
      used = 0;
      continue;
    }
    if (used + glyph.width > width && line.length) {
      // 避免中文句末标点出现在新行行首。
      if (/^[，。；：！？、）】》%]$/.test(glyph.text) && line.length > 1) {
        const previous = line.pop()!;
        lines.push(line);
        line = [previous];
        used = previous.width;
      } else {
        lines.push(line);
        line = [];
        used = 0;
      }
    }
    line.push(glyph);
    used += glyph.width;
  }
  if (line.length || !lines.length) lines.push(line);
  return lines;
}

function paintLine(
  page: PDFPage,
  font: PDFFont,
  line: Glyph[],
  x: number,
  y: number,
) {
  // 合并相同字号和基线的连续文字，减少 PDF 对象数量并保留上下标。
  for (let i = 0; i < line.length; ) {
    const first = line[i];
    let text = "",
      width = 0;
    while (
      i < line.length &&
      line[i].size === first.size &&
      line[i].rise === first.rise
    ) {
      text += line[i].text;
      width += line[i].width;
      i++;
    }
    if (text)
      page.drawText(text, {
        x,
        y: y + first.rise,
        size: first.size,
        font,
        color: rgb(0, 0, 0),
      });
    x += width;
  }
}

export async function renderPatentPdf(data: PatentExportData): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  fontBytes ??= readFile(
    join(process.cwd(), "assets/fonts/NotoSerifSC-Regular.ttf"),
  );
  // 使用静态 TrueType 字体，避免 CFF 子集显示方框并减少导出文件体积。
  const font = await pdf.embedFont(await fontBytes, { subset: true });
  pdf.setTitle(plainPatentText(data.title));
  pdf.setSubject(data.number);
  pdf.setCreator("专利助手");
  const groups: Group[] = [];
  const newGroup = (title: string): Group => {
    const page = pdf.addPage([WIDTH, HEIGHT]);
    const group = { title, pages: [page], page, y: TOP };
    groups.push(group);
    return group;
  };
  const nextPage = (group: Group) => {
    group.page = pdf.addPage([WIDTH, HEIGHT]);
    group.pages.push(group.page);
    group.y = TOP;
  };
  const center = (
    page: PDFPage,
    text: string,
    y: number,
    size: number,
    x = LEFT,
    width = BODY_WIDTH,
  ) => {
    for (const line of wrapped(text, font, size, width)) {
      paintLine(
        page,
        font,
        line,
        x +
          Math.max(
            0,
            (width - line.reduce((n, glyph) => n + glyph.width, 0)) / 2,
          ),
        y,
      );
      y -= size * 1.7;
    }
    return y;
  };
  const paragraph = (
    group: Group,
    text: string,
    options: { size?: number; heading?: boolean; centered?: boolean } = {},
  ) => {
    const size = options.size || 11.5,
      leading = options.heading ? 23 : 19;
    const lines = wrapped(text, font, size, BODY_WIDTH);
    if (group.y - (options.heading ? leading * 2 : leading) < BOTTOM)
      nextPage(group);
    if (options.heading) group.y -= 5;
    for (const line of lines) {
      if (group.y < BOTTOM) nextPage(group);
      const x = options.centered
        ? LEFT +
          (BODY_WIDTH - line.reduce((n, glyph) => n + glyph.width, 0)) / 2
        : LEFT;
      paintLine(group.page, font, line, x, group.y);
      group.y -= leading;
    }
    group.y -= options.heading ? 2 : 4;
  };
  const figure = async (group: Group, image: ExportImage) => {
    if (!image.data || !image.width || !image.height) {
      paragraph(group, `${image.label}（原始图像暂时无法读取）`, {
        centered: true,
      });
      return;
    }
    const embedded = await pdf.embedPng(image.data);
    const scale = Math.min(BODY_WIDTH / image.width, 300 / image.height);
    const width = image.width * scale,
      height = image.height * scale;
    if (group.y - height - 34 < BOTTOM) nextPage(group);
    group.page.drawImage(embedded, {
      x: LEFT + (BODY_WIDTH - width) / 2,
      y: group.y - height,
      width,
      height,
    });
    group.y -= height + 17;
    center(group.page, image.label, group.y, 11);
    group.y -= 27;
  };

  const cover = newGroup("著录信息与摘要");
  const firstCover = cover.page;
  firstCover.drawText("专利文献", { x: LEFT, y: 786, size: 12, font });
  center(firstCover, `(12) ${publicationType(data.kind)}`, 753, 17);
  const numberWidth = font.widthOfTextAtSize(data.number, 12);
  firstCover.drawText(data.number, {
    x: Math.max(LEFT, WIDTH - RIGHT - numberWidth),
    y: 721,
    size: 12,
    font,
  });
  firstCover.drawText(`公开（公告）日 ${data.publicationDate || "未收录"}`, {
    x: LEFT,
    y: 701,
    size: 10.5,
    font,
  });
  firstCover.drawLine({
    start: { x: LEFT, y: 687 },
    end: { x: WIDTH - RIGHT, y: 687 },
    thickness: 0.7,
  });
  cover.y = 668;
  const columnWidth = (BODY_WIDTH - 20) / 2;
  const leftText = [
    `(21) 申请号 ${data.applicationNumber || "未收录"}`,
    `(22) 申请日 ${data.applicationDate || "未收录"}`,
    ...data.applicants.flatMap((applicant, i) => [
      `${i ? "申请人" : "(71) 申请人"} ${applicant.name}`,
      ...(applicant.address ? [`地址 ${applicant.address}`] : []),
    ]),
    ...(data.inventors.length
      ? [`(72) 发明人 ${data.inventors.join("　")}`]
      : []),
  ].flatMap((text) =>
    wrapped(text, font, 10.5, columnWidth).map((line) => line),
  );
  const rightText = ["(51) Int.Cl.", ...data.ipcCodes].flatMap((text) =>
    wrapped(text, font, 10.5, columnWidth),
  );
  const maxLines = Math.max(leftText.length, rightText.length);
  for (let i = 0; i < maxLines; i++) {
    if (cover.y < 160) nextPage(cover);
    if (leftText[i]) paintLine(cover.page, font, leftText[i], LEFT, cover.y);
    if (rightText[i])
      paintLine(
        cover.page,
        font,
        rightText[i],
        LEFT + columnWidth + 20,
        cover.y,
      );
    cover.y -= 17;
  }
  cover.y -= 20;
  if (cover.y < 290) nextPage(cover);
  cover.page.drawLine({
    start: { x: LEFT, y: cover.y },
    end: { x: WIDTH - RIGHT, y: cover.y },
    thickness: 0.7,
  });
  cover.y -= 21;
  paragraph(cover, `(54) ${data.title}`, { size: 12.5 });
  paragraph(cover, "(57) 摘要", { size: 11 });
  const abstractTop = cover.y;
  const abstractLines = wrapped(
    data.abstract || "数据库未提供摘要。",
    font,
    11,
    columnWidth,
  );
  const abstractFigure = data.images.find(
    (image) => image.section === "abstract",
  );
  if (abstractFigure?.data && abstractFigure.width && abstractFigure.height) {
    const image = await pdf.embedPng(abstractFigure.data);
    const scale = Math.min(
      columnWidth / abstractFigure.width,
      Math.max(100, abstractTop - BOTTOM - 25) / abstractFigure.height,
      300 / abstractFigure.height,
    );
    cover.page.drawImage(image, {
      x:
        LEFT +
        columnWidth +
        20 +
        (columnWidth - abstractFigure.width * scale) / 2,
      y: abstractTop - abstractFigure.height * scale + 10,
      width: abstractFigure.width * scale,
      height: abstractFigure.height * scale,
    });
  } else if (abstractFigure?.missing) {
    center(
      cover.page,
      "摘要附图暂时无法读取",
      abstractTop,
      10,
      LEFT + columnWidth + 20,
      columnWidth,
    );
  }
  for (const line of abstractLines) {
    if (cover.y < BOTTOM) nextPage(cover);
    paintLine(cover.page, font, line, LEFT, cover.y);
    cover.y -= 18;
  }

  const claims = newGroup("权利要求书");
  for (const claim of data.claims.length
    ? data.claims
    : ["数据库未提供权利要求书。"])
    paragraph(claims, claim);
  const description = newGroup("说明书");
  const inline = data.images.filter((image) => image.section === "inline");
  const used = new Set<ExportImage>();
  paragraph(description, data.title, { size: 13, centered: true });
  for (const item of numberedDescription(
    data.description.length
      ? data.description
      : [{ text: "数据库未提供说明书正文。" }],
  )) {
    for (const part of splitPatentImageText(item.text)) {
      if (part.type === "text") { if (part.value.trim()) paragraph(description, part.value, { heading: item.heading }); }
      else {
        const found = findPatentImage(part.value, inline, image => image.fileName);
        if (found) { used.add(found); await figure(description, found); }
        else paragraph(description, `图片 ${part.value} 无法匹配`);
      }
    }
  }
  if (inline.some(image => !used.has(image))) {
    paragraph(description, "正文图表", { heading: true });
    for (const image of inline.filter(image => !used.has(image))) await figure(description, image);
  }
  const drawings = data.images.filter((image) => image.section === "drawings");
  if (drawings.length) {
    const group = newGroup("说明书附图");
    for (const image of drawings) await figure(group, image);
  }
  const extraAbstracts = data.images
    .filter((image) => image.section === "abstract")
    .slice(1);
  if (extraAbstracts.length) {
    const group = newGroup("摘要附图");
    for (const image of extraAbstracts) await figure(group, image);
  }

  for (const group of groups)
    for (const [index, page] of group.pages.entries()) {
      const absolute = pdf.getPages().indexOf(page) + 1;
      if (page !== firstCover) {
        page.drawText(data.number, { x: LEFT, y: 800, size: 10, font });
        center(page, group.title, 798, 14);
        const count = `${index + 1}/${group.pages.length} 页`;
        page.drawText(count, {
          x: WIDTH - RIGHT - font.widthOfTextAtSize(count, 10),
          y: 800,
          size: 10,
          font,
        });
        page.drawLine({
          start: { x: LEFT, y: 787 },
          end: { x: WIDTH - RIGHT, y: 787 },
          thickness: 0.5,
        });
      }
      center(page, String(absolute), 36, 10);
    }
  firstCover.drawText("根据系统收录数据整理", {
    x: LEFT,
    y: 36,
    size: 8.5,
    font,
  });
  return Buffer.from(await pdf.save());
}
