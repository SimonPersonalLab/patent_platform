function publicationParts(input: string) {
  const normalized = input.replace(/\s+/g, "").toUpperCase();
  const match = normalized.match(/^([A-Z]{2})?(\d{7,13})([A-Z]\d?)?$/);
  if (!match) return null;
  const [, country, digits, kind] = match;
  return { normalized, country, digits, kind };
}

type Publication = {
  docNumber?: string | null;
  kind?: string | null;
  country?: string | null;
};

/** 只补全缺失的国家和文献类型，号码中已有的前后缀优先。 */
export function formatPublicationNumber({
  docNumber,
  kind,
  country,
}: Publication) {
  const raw = String(docNumber ?? "").trim();
  const parts = publicationParts(raw);
  if (!parts) return raw;
  const prefix = country?.trim().toUpperCase() || "";
  const suffix = kind?.trim().toUpperCase() || "";
  return (
    (parts.country || (/^[A-Z]{2}$/.test(prefix) ? prefix : "CN")) +
    parts.digits +
    (parts.kind || (/^[A-Z]\d?$/.test(suffix) ? suffix : ""))
  );
}

/** 只替换本次引用中出现的公开号。同号有多个版本时，纯数字只补 CN。 */
export function createPublicationTextFormatter(patents: Publication[]) {
  const numbers = new Map<string, string>();
  for (const patent of patents) {
    const full = formatPublicationNumber(patent);
    const parts = publicationParts(full);
    if (parts?.country !== "CN") continue;
    const { digits, kind } = parts;
    if (kind) numbers.set(digits + kind, full);
    const previous = numbers.get(digits);
    numbers.set(digits, previous && previous !== full ? `CN${digits}` : full);
  }
  return (text: string) =>
    numbers.size
      ? text.replace(
          /(?<![a-z0-9]|\d\.)(?:CN[ \t]*)?(\d{7,13})(?:[ \t]*([A-Z]\d?))?(?![a-z0-9]|\.\d)/gi,
          (raw, digits: string, kind?: string) =>
            numbers.get(digits + (kind?.toUpperCase() || "")) || raw,
        )
      : text;
}

/** 公开文献号码和文献类型分开存储；不猜测用户未给出的类型后缀。 */
export function parsePatentNumber(input: string) {
  const parts = publicationParts(input);
  if (!parts || (parts.country && parts.country !== "CN")) return null;
  const { normalized, digits, kind } = parts;
  // 未指定文献类型时匹配该号码的各版本；仅构造合法候选并走精确索引，不做任意模糊匹配。
  const suffixes = kind
    ? [kind]
    : [
        "",
        ...Array.from({ length: 26 }, (_, index) =>
          String.fromCharCode(65 + index),
        ).flatMap((letter) => [
          letter,
          ...Array.from({ length: 10 }, (_, digit) => `${letter}${digit}`),
        ]),
      ];
  const variants = [
    ...new Set([
      normalized,
      digits,
      `CN${digits}`,
      ...suffixes.flatMap((suffix) => [
        `${digits}${suffix}`,
        `CN${digits}${suffix}`,
      ]),
    ]),
  ];
  return { normalized, digits, kind, variants };
}

export function extractPatentNumbers(question: string) {
  if (!/专利|公开号|公告号|文献号|CN\s*\d/i.test(question)) return [];
  const numbers = [
    ...question.matchAll(
      /(?<![a-z0-9])(?:CN\s*)?\d{7,13}(?:[A-Z]\d?)?(?![a-z0-9])/gi,
    ),
  ]
    .map((match) => parsePatentNumber(match[0])?.normalized)
    .filter((item): item is string => !!item);
  return [...new Set(numbers)];
}

export function extractPatentNumber(question: string) {
  const unique = extractPatentNumbers(question);
  return unique.length === 1 ? unique[0] : undefined;
}

/** 卡片中的号码与文献类型分开存储时，补全类型，避免把授权文本与公开文本混淆。 */
export function patentNumberForAnalysis(number: string, kind?: string) {
  const full = formatPublicationNumber({ docNumber: number, kind });
  return /^CN\d{7,13}(?:[A-Z]\d?)?$/.test(full) ? full : null;
}
