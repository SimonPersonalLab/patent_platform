import {
  parsePatentDisplayText,
  type PatentDisplayPart,
} from "../../domain/patent-display-text";

export type ExportImage = {
  fileName?: string | null;
  label: string;
  section: "abstract" | "inline" | "drawings";
  data?: Buffer;
  width?: number;
  height?: number;
  missing?: boolean;
};
export type ExportParagraph = { text: string; heading?: boolean };
export interface PatentExportData {
  id: string;
  number: string;
  kind: string;
  title: string;
  applicationNumber: string;
  applicationDate: string;
  publicationDate: string;
  applicants: { name: string; address?: string }[];
  inventors: string[];
  ipcCodes: string[];
  abstract: string;
  claims: string[];
  description: ExportParagraph[];
  images: ExportImage[];
  warnings: string[];
}

export function storedText(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = value.trim();
  for (let depth = 0; depth < 3; depth++) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "string") break;
      text = parsed;
    } catch {
      break;
    }
  }
  return text
    .replace(/\\r\\n|\\n/g, "\n")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim();
}

export function splitExportClaims(raw: string): string[] {
  let value: unknown = raw;
  try {
    value = JSON.parse(raw);
  } catch {
    /* 普通正文 */
  }
  if (value && typeof value === "object" && !Array.isArray(value))
    value = (value as Record<string, unknown>).claims ?? value;
  if (Array.isArray(value))
    return value.flatMap((claim, index) => {
      const text = storedText(
        typeof claim === "string"
          ? claim
          : (claim?.text ?? claim?.claim_text ?? claim?.content),
      );
      return text
        ? [
            /^\d+[.、．]/.test(text)
              ? text
              : `${claim?.number ?? claim?.num ?? index + 1}.${text}`,
          ]
        : [];
    });
  const text = storedText(typeof value === "string" ? value : raw);
  return text
    .split(/\n(?=\s*\d+[.、．])/)
    .map((part) => part.trim())
    .filter(Boolean);
}

const headings = [
  ["technical_field", "技术领域"],
  ["background_art", "背景技术"],
  ["disclosure", "发明内容"],
  ["beneficial_effect", "有益效果"],
  ["drawings_description", "附图说明"],
  ["embodiment", "具体实施方式"],
] as const;

export function descriptionParagraphs(
  raw: string,
  drawings = "",
): ExportParagraph[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* 普通正文 */
  }
  const output: ExportParagraph[] = [];
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const known = new Set<string>();
    for (const [key, defaultTitle] of headings) {
      const text = storedText(record[key]);
      if (!text) continue;
      known.add(key);
      const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const first = lines[0];
      if (first === defaultTitle || (key === "disclosure" && first === "实用新型内容"))
        lines.shift();
      output.push(
        { text: defaultTitle, heading: true },
        ...lines.map((line) => ({ text: line })),
      );
    }
    // 未识别的正文文本仍导出，避免因 ETL 新增章节而丢失内容。
    for (const [key, text] of Object.entries(record))
      if (!known.has(key) && typeof text === "string" && text.trim())
        output.push(
          ...storedText(text)
            .split("\n")
            .filter(Boolean)
            .map((line) => ({ text: line })),
        );
  } else {
    output.push(
      ...storedText(raw)
        .split("\n")
        .filter(Boolean)
        .map((line) => ({
          text: line.trim() === "实用新型内容" ? "发明内容" : line,
          heading:
            /^(技术领域|背景技术|发明内容|实用新型内容|有益效果|附图说明|具体实施方式)$/.test(
              line.trim(),
            ),
        })),
    );
  }
  const drawingText = storedText(drawings);
  if (
    drawingText &&
    !output.some((paragraph) => paragraph.text === "附图说明") &&
    !output.some((paragraph) => paragraph.text.includes(drawingText))
  )
    output.push(
      { text: "附图说明", heading: true },
      ...drawingText
        .split("\n")
        .filter(Boolean)
        .map((text) => ({ text })),
    );
  return output;
}

export function plainPatentText(value: string): string {
  const flatten = (parts: PatentDisplayPart[]): string =>
    parts
      .map((part) => (typeof part === "string" ? part : flatten(part.children)))
      .join("");
  return flatten(parsePatentDisplayText(value));
}

export function documentNumber(country: string, number: string, kind: string) {
  const compact = number.replace(/\s/g, "");
  return `${/^[A-Z]{2}/i.test(compact) ? "" : country}${compact}${kind && !compact.endsWith(kind) ? kind : ""}`;
}

export function publicationType(kind: string) {
  return (
    (
      {
        A: "发明专利申请",
        B: "发明专利",
        U: "实用新型专利",
        S: "外观设计专利",
        D: "外观设计专利",
      } as Record<string, string>
    )[kind] || "专利文献"
  );
}

export function numberedDescription(
  paragraphs: ExportParagraph[],
): ExportParagraph[] {
  let index = 0;
  return paragraphs.map((paragraph) => {
    if (paragraph.heading) return paragraph;
    const number = paragraph.text.match(/^\s*\[(\d+)\]/);
    if (number) {
      index = Number(number[1]);
      return paragraph;
    }
    return {
      ...paragraph,
      text: `[${String(++index).padStart(4, "0")}]　${paragraph.text}`,
    };
  });
}

export function exportFilename(
  data: Pick<PatentExportData, "number" | "title">,
  format: "pdf" | "docx",
) {
  return `${
    plainPatentText(`${data.number}-${data.title}`)
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 110) || "专利文献"
  }.${format}`;
}
