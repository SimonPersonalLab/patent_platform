/** 公开文献号码和文献类型分开存储；不猜测用户未给出的类型后缀。 */
export function parsePatentNumber(input: string) {
  const normalized = input.replace(/\s+/g, "").toUpperCase();
  const match = normalized.match(/^(?:CN)?(\d{7,13})([A-Z]\d?)?$/);
  if (!match) return null;
  const [, digits, kind] = match;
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
  const parsed = parsePatentNumber(number);
  if (!parsed) return null;
  return `CN${parsed.digits}${parsed.kind || (/^[A-Z]\d?$/i.test(kind || "") ? kind!.toUpperCase() : "")}`;
}
