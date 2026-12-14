export type PatentDisplayPart =
  | string
  | { type: "sub" | "sup"; children: PatentDisplayPart[] };

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  le: "≤",
  ge: "≥",
  plusmn: "±",
  times: "×",
  middot: "·",
  deg: "°",
};

function decodeEntities(text: string) {
  // 兼容一次或重复转义的 ETL 文本；恢复后的内容仍由 React 按文本输出。
  for (let depth = 0; depth < 4; depth++) {
    const decoded = text.replace(
      /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
      (entity, name: string) => {
        if (!name.startsWith("#")) return entities[name] ?? entity;
        const hex = /^#x/i.test(name);
        const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point > 0 &&
          point <= 0x10ffff &&
          !(point >= 0xd800 && point <= 0xdfff)
          ? String.fromCodePoint(point)
          : entity;
      },
    );
    if (decoded === text) break;
    text = decoded;
  }
  return text;
}

/** 只解析上下标白名单，不将数据库文本作为 HTML 执行。 */
export function parsePatentDisplayText(input: string): PatentDisplayPart[] {
  const text = decodeEntities(input).replace(/<(\/?)(sub|sup)gt;/gi, "<$1$2>");
  const root: PatentDisplayPart[] = [];
  const stack: {
    type: "sub" | "sup";
    opening: string;
    children: PatentDisplayPart[];
  }[] = [];
  const current = () => stack.at(-1)?.children ?? root;
  let position = 0;
  for (const match of text.matchAll(/<(\/?)(sub|sup)\s*>/gi)) {
    if (match.index > position)
      current().push(text.slice(position, match.index));
    const type = match[2].toLowerCase() as "sub" | "sup";
    if (!match[1]) {
      stack.push({ type, opening: match[0], children: [] });
    } else if (stack.at(-1)?.type === type) {
      const frame = stack.pop()!;
      current().push({ type, children: frame.children });
    } else {
      current().push(match[0]);
    }
    position = match.index + match[0].length;
  }
  if (position < text.length) current().push(text.slice(position));
  // 不猜测残缺原文的上下标范围；未闭合标签保留为普通文字。
  while (stack.length) {
    const frame = stack.pop()!;
    current().push(frame.opening, ...frame.children);
  }
  return root;
}

function partsLength(parts: PatentDisplayPart[]): number {
  return parts.reduce(
    (total, part) =>
      total +
      (typeof part === "string"
        ? Array.from(part).length
        : partsLength(part.children)),
    0,
  );
}

export function patentDisplayTextLength(text: string) {
  return partsLength(parsePatentDisplayText(text));
}

/** 在解析后截取可见字符，保留上下标结构及完整的 Unicode 字符。 */
export function clipPatentDisplayParts(
  parts: PatentDisplayPart[],
  limit: number,
) {
  let remaining = Math.max(0, Math.floor(limit));
  const truncated = partsLength(parts) > remaining;
  function clip(items: PatentDisplayPart[]): PatentDisplayPart[] {
    const output: PatentDisplayPart[] = [];
    for (const part of items) {
      if (!remaining) break;
      if (typeof part === "string") {
        const characters = Array.from(part).slice(0, remaining);
        output.push(characters.join(""));
        remaining -= characters.length;
      } else {
        output.push({ type: part.type, children: clip(part.children) });
      }
    }
    return output;
  }
  return { parts: clip(parts), truncated };
}
