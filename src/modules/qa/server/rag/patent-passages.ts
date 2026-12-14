import { fitTokenBudget, getQaInputBudget, tokenBudget } from "./input-budget";

export type PatentSection = "claims" | "description";
export interface PatentPassage {
  chunk: number;
  section: PatentSection;
  start: number;
  end: number;
  text: string;
}
export interface PatentReading {
  totalChunks: number;
  totalTokensEstimate: number;
  selected: PatentPassage[];
  complete: boolean;
  nextChunk: number | null;
  tokensEstimate: number;
}

/** 保留原文字符位置；按段落/权利要求分块，超长单段再拆分，不改写原文。 */
export function chunkPatent(material: { claims: string; description: string }) {
  const chunks: PatentPassage[] = [];
  const chunkBudget = Math.min(
    1200,
    Math.max(64, Math.floor(getQaInputBudget().evidence / 40)),
  );
  for (const section of ["claims", "description"] as const) {
    const text = material[section] || "";
    let offset = 0;
    const paragraphs = text.split(/(?<=\n)|(?=\b\d+[.、．])/u);
    for (const paragraph of paragraphs) {
      let rest = paragraph;
      while (rest) {
        const part = fitTokenBudget(rest, chunkBudget);
        chunks.push({
          chunk: chunks.length,
          section,
          start: offset,
          end: offset + part.length,
          text: part,
        });
        offset += part.length;
        rest = rest.slice(part.length);
      }
    }
  }
  return chunks;
}

export function selectPatentPassages(
  material: { claims: string; description: string },
  question: string,
  options: {
    section?: PatentSection | "all";
    startChunk?: number;
    budget?: number;
  } = {},
): PatentReading {
  const all = chunkPatent(material);
  const candidates = all.filter(
    (item) =>
      !options.section ||
      options.section === "all" ||
      item.section === options.section,
  );
  const limit = options.budget || getQaInputBudget().evidence;
  const terms = [
    ...new Set(question.match(/[a-zA-Z0-9]+|[\u4e00-\u9fff]{2,}/g) || []),
  ].flatMap((term) =>
    /^[\u4e00-\u9fff]+$/.test(term)
      ? Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2))
      : [term],
  );
  const score = (item: PatentPassage) => {
    const claims = /权利要求|保护范围|核心/.test(question);
    const implementation = /实施例|具体实施|实施方式/.test(question);
    return (
      terms.reduce((sum, term) => sum + (item.text.includes(term) ? 2 : 0), 0) +
      (claims && item.section === "claims" ? 100 : 0) +
      (implementation && item.section === "description" ? 50 : 0) +
      (/技术方案|解释|原理/.test(question) &&
      /发明内容|技术方案|其特征在于/.test(item.text)
        ? 15
        : 0)
    );
  };
  const ordered =
    options.startChunk !== undefined
      ? candidates.filter((item) => item.chunk >= options.startChunk!)
      : [...candidates].sort((a, b) => {
          // 独立权利要求连续读取，不能因词频跳过其中间段。
          if (/权利要求|保护范围|核心/.test(question)) {
            if (a.section !== b.section) return a.section === "claims" ? -1 : 1;
            if (a.section === "claims") return a.chunk - b.chunk;
          }
          return score(b) - score(a) || a.chunk - b.chunk;
        });
  const selected: PatentPassage[] = [];
  let used = 0;
  for (const item of ordered) {
    const cost = tokenBudget(JSON.stringify(item));
    if (used + cost > limit) {
      if (
        options.startChunk !== undefined ||
        (/权利要求|保护范围|核心/.test(question) && item.section === "claims")
      )
        break;
      continue;
    }
    selected.push(item);
    used += cost;
  }
  selected.sort((a, b) => a.chunk - b.chunk);
  const chosen = new Set(selected.map((item) => item.chunk));
  const missing = candidates.filter(
    (item) =>
      !chosen.has(item.chunk) &&
      (options.startChunk === undefined || item.chunk >= options.startChunk),
  );
  return {
    totalChunks: all.length,
    totalTokensEstimate:
      tokenBudget(material.claims) + tokenBudget(material.description),
    selected,
    complete: all.length > 0 && selected.length === all.length,
    nextChunk: missing[0]?.chunk ?? null,
    tokensEstimate: used,
  };
}

export function formatPatentReading(reading: PatentReading) {
  return reading.selected
    .map(
      (item) =>
        `${item.section === "claims" ? "权利要求" : "说明书"} [段${item.chunk}，字符${item.start}–${item.end}]：\n${item.text}`,
    )
    .join("\n\n");
}
