import AdmZip from "adm-zip";
import { posix } from "node:path";
import { imageSize } from "./images";
import { findFigureName, readFigureTitle } from "../domain/figure-names";

const decode = (value: string) =>
  value.replace(
    /&#x([\da-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi,
    (entity, hex, decimal, name) => {
      if (hex || decimal) {
        const code = parseInt(hex || decimal, hex ? 16 : 10);
        return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
      }
      return (
        (
          { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<
            string,
            string
          >
        )[String(name).toLowerCase()] || entity
      );
    },
  );
const attrs = (tag: string) =>
  Object.fromEntries(
    [...tag.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/g)].map((match) => [
      match[1],
      decode(match[3]),
    ]),
  );
const paragraphText = (xml: string) =>
  [
    ...xml.matchAll(
      /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:br|cr|tab)\b[^>]*\/?\s*>/g,
    ),
  ]
    .map((match) => (match[1] === undefined ? "\n" : decode(match[1])))
    .join("");

/** 按正文中的图片引用顺序提取，优先使用图片附近的原文图题。 */
export function extractNamedDocxImages(buffer: Buffer) {
  const zip = new AdmZip(buffer);
  const document = zip.getEntry("word/document.xml")
    ? zip.readAsText("word/document.xml")
    : "";
  const relationships = zip.getEntry("word/_rels/document.xml.rels")
    ? zip.readAsText("word/_rels/document.xml.rels")
    : "";
  const targets = new Map<string, string>();
  for (const match of relationships.matchAll(/<Relationship\b[^>]*\/?\s*>/g)) {
    const item = attrs(match[0]);
    if (
      !item.Type?.endsWith("/image") ||
      item.TargetMode === "External" ||
      !item.Target
    )
      continue;
    const target = posix.normalize(
      item.Target.startsWith("/")
        ? item.Target.slice(1)
        : posix.join("word", item.Target),
    );
    if (target.startsWith("word/media/")) targets.set(item.Id, target);
  }
  const paragraphs = (document.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) || []).map(
    (xml) => ({ xml, text: paragraphText(xml) }),
  );
  const references = paragraphs.flatMap((paragraph, index) =>
    [
      ...paragraph.xml.matchAll(/\br:(?:embed|id)\s*=\s*(["'])(.*?)\1/g),
    ].flatMap((match) => {
      const target = targets.get(decode(match[2]));
      return target ? [{ target, paragraph: index }] : [];
    }),
  );
  const candidates = references.length
    ? references
    : zip
        .getEntries()
        .filter(
          (entry) =>
            /^word\/media\//i.test(entry.entryName) && !entry.isDirectory,
        )
        .map((entry) => ({ target: entry.entryName, paragraph: -1 }));
  const claimed = new Set<number>();
  const raw = paragraphs.map((item) => item.text).join("\n");
  const completeSequence = candidates.every(
    (_, index) => !!findFigureName(raw, index + 1),
  );
  const usedNumbers = new Set<number>();
  return candidates.flatMap((item, index) => {
    try {
      const entry = zip.getEntry(item.target);
      if (!entry) return [];
      const data = entry.getData(),
        dimensions = imageSize(data);
      let caption = "";
      if (item.paragraph >= 0) {
        // 优先图下标题；上方标题仅在未被另一张图片使用时采用。
        const positions = [item.paragraph];
        for (const direction of [1, -1])
          for (let offset = 1; offset <= 5; offset++) {
            const position = item.paragraph + offset * direction,
              paragraph = paragraphs[position];
            if (!paragraph || /\br:(?:embed|id)=/.test(paragraph.xml)) break;
            if (!paragraph.text.trim()) continue;
            positions.push(position);
            break;
          }
        for (const position of positions) {
          if (claimed.has(position)) continue;
          const titles = paragraphs[position].text
            .split(/\r?\n/)
            .map(readFigureTitle)
            .filter((title) => !!title);
          if (titles.length !== 1) continue;
          caption = titles[0]!.name;
          usedNumbers.add(titles[0]!.number);
          claimed.add(position);
          break;
        }
        if (!caption && completeSequence && !usedNumbers.has(index + 1)) {
          caption = findFigureName(raw, index + 1);
          usedNumbers.add(index + 1);
        }
      }
      return [
        {
          name: `DOCX内嵌附图${index + 1}.${dimensions.mime === "image/png" ? "png" : "jpg"}`,
          mime: dimensions.mime,
          data,
          caption,
        },
      ];
    } catch {
      return [];
    }
  });
}
