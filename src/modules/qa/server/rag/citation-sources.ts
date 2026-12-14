import type { RagResult, PatentEvidence, RagSource, RagHistory } from "../../contracts/rag";

export function isEvidenceFollowUp(question: string) {
  return /该专利|这(?:个|件|项|些|[一二两三四五六七八九十\d]+件)?专利|前[一二两三四五六七八九十\d]+件专利|上述|前述|它(?:们)?|其(?:创新|应用|技术|价值|权利|方案)|刚才|上一轮|继续|第[一二三四五六七八九十\d]+件|这些资料|该资料|这份资料|^(?:进行)?具体权利要求对比/.test(
    question,
  );
}

/** 用用户明确指定的专利号码绑定追问对象，不把候选列表当作全部分析对象。 */
export function scopeQaPatentEvidence(
  question: string,
  history: RagHistory,
  previous: RagResult,
): RagResult {
  const numbers = (text: string) => [...new Set(text.match(/\d{7,13}/g) || [])];
  let requested = numbers(question);
  if (
    !requested.length &&
    isEvidenceFollowUp(question) &&
    !/第[一二三四五六七八九十\d]+件|第[一二三四五六七八九十\d]+轮/.test(
      question,
    )
  ) {
    for (const message of [...history].reverse()) {
      if (message.role !== "user") continue;
      requested = numbers(message.content);
      if (requested.length) break;
    }
  }
  if (!requested.length) return previous;
  const patents = (previous.patents || []).filter((item) =>
    requested.includes(item.docNumber.match(/\d{7,13}/)?.[0] || ""),
  );
  return patents.length === requested.length
    ? { ...previous, patents, sources: [], query: "" }
    : previous;
}

export function canUsePreviousEvidence(question: string, previous: RagResult) {
  const round = question.match(/第([一二两三四五六七八九十\d]+)轮/);
  if (!round) return true;
  const chinese: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  const number = /^\d+$/.test(round[1]) ? Number(round[1]) : chinese[round[1]];
  return number !== undefined && number === previous.turnNumber;
}

/** 引用编号属于回答，不属于全会话；只从本轮证据或其明确的前序证据恢复。 */
export function completeCitationSources(
  answer: string,
  current: RagResult,
  previous?: RagResult,
  knownPatents: PatentEvidence[] = [],
): RagResult {
  if (previous && !canUsePreviousEvidence(current.question || "", previous))
    previous = undefined;
  if (previous && current.question && !isEvidenceFollowUp(current.question)) {
    const identifiesPatent = (previous.patents || []).some((item) => {
      const digits = item.docNumber.match(/\d{7,13}/)?.[0];
      return (
        answer.includes(item.docNumber) || (!!digits && answer.includes(digits))
      );
    });
    const identifiesSource = previous.sources.some(
      (item) => item.title.length >= 4 && answer.includes(item.title),
    );
    if (!identifiesPatent && !identifiesSource) previous = undefined;
  }
  const text = answer.replace(
    /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,
    "",
  );
  const citationText = text.replace(/`[^`\n]*`/g, "");
  const citations = [
    ...citationText.matchAll(
      /\[((?:专利|发明|文献|资料)\s*)?(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\]/g,
    ),
  ];
  if (!citations.length) {
    // 没有编号时仍按正文明确的号码/标题核对，不能把全部检索候选当成引用。
    const pool = [
      ...(current.patents || []),
      ...(previous?.patents || []),
      ...knownPatents,
    ];
    const patents = pool
      .filter((item, index) => {
        const digits = item.docNumber.match(/\d{7,13}/)?.[0];
        return (
          pool.findIndex((p) => p.id === item.id) === index &&
          ((!!digits && new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(text)) ||
            (item.title.length >= 6 && text.includes(item.title)))
        );
      })
      .map((item) => {
        const original = pool.find((p) => p.id === item.id && !!p.material);
        return !item.material && original
          ? { ...item, material: original.material, reading: original.reading }
          : { ...item };
      });
    const sourcePool = [...current.sources, ...(previous?.sources || [])];
    const sources = sourcePool.filter(
      (item, index) =>
            item.title.length >= 4 &&
        text.includes(item.title) &&
        sourcePool.findIndex(
          (s) =>
            s.id === item.id &&
            s.knowledgeBaseId === item.knowledgeBaseId &&
            s.knowledgeId === item.knowledgeId,
        ) === index,
    );
    return {
      ...current,
      patents,
      sources,
      status: sources.length ? "ready" : "disabled",
      query: sources.length
        ? current.query || previous?.query || "历史引用资料"
        : "",
      inheritedSources:
        current.inheritedSources ||
        patents.some(
          (p) => !current.patents?.some((item) => item.id === p.id),
        ) ||
        sources.some((s) => !current.sources.some((item) => item.id === s.id)),
    };
  }
  const patents: PatentEvidence[] = [];
  const sources: RagSource[] = [];
  const missing = new Set<string>();
  let inherited = current.inheritedSources || false;
  for (const match of citations) {
    const label = (match[1] || "").trim();
    for (const number of match[2].split(/[,，、]/).map(Number)) {
      const patent =
        current.patents?.find((item) => item.number === number) ||
        previous?.patents?.find((item) => item.number === number);
      const source =
        current.sources.find((item) => item.number === number) ||
        previous?.sources.find((item) => item.number === number);
      const usePatent =
        label === "专利" ||
        label === "发明" ||
        (label !== "资料" && !source && !!patent);
      if (usePatent && patent) {
        inherited ||= !current.patents?.some((item) => item.number === number);
        if (!patents.some((item) => item.number === number))
          patents.push({ ...patent });
      } else if (!usePatent && source) {
        inherited ||= !current.sources.some((item) => item.number === number);
        if (!sources.some((item) => item.number === number))
          sources.push({ ...source });
      } else missing.add(`[${label}${number}]`);
    }
  }
  return {
    ...current,
    patents,
    sources,
    inheritedSources: inherited,
    status: sources.length ? "ready" : "disabled",
    query: sources.length
      ? current.query || previous?.query || "历史引用资料"
      : "",
    notices: [
      ...new Set([
        ...(current.notices || []),
        ...[...missing].map(
          (label) =>
            `引用 ${label} 未找到可核对的来源，不能将该引用视为已验证依据。`,
        ),
      ]),
    ],
  };
}

/** 展示编号独立于检索编号；一次性替换，避免 8→1、1→2 产生串号。 */
export function renumberQaCitations(answer: string, result: RagResult) {
  const ordered: PatentEvidence[] = [];
  const numbers = new Map<number, number>();
  const orderedSources: RagSource[] = [];
  const sourceNumbers = new Map<number, number>();
  const addSource = (source: RagSource) => {
    if (!sourceNumbers.has(source.number)) {
      sourceNumbers.set(source.number, orderedSources.length + 1);
      orderedSources.push({ ...source, number: orderedSources.length + 1 });
    }
    return sourceNumbers.get(source.number)!;
  };
  const add = (patent: PatentEvidence) => {
    if (!numbers.has(patent.number)) {
      numbers.set(patent.number, ordered.length + 1);
      ordered.push({ ...patent, number: ordered.length + 1 });
    }
    return numbers.get(patent.number)!;
  };
  // 代码、链接和图片不是正文引注，保留原样，不参与编号。
  const pattern = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|!?\[[^\]\n]*\]\([^\n]*?\)|\[([^\]\n]*)\]\[(?!(?:(?:专利|发明|文献|资料)\s*)?\d{1,3}(?:\s*[,，、]\s*\d{1,3})*\])[^\]\n]*\]|\[((?:专利|发明|文献|资料)\s*)?(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\]/g;
  const content = answer.replace(pattern, (match, _link, label, digits) => {
    if (!digits) return match;
    const rewritten = digits.split(/[,，、]/).map((value: string) => {
      const number = Number(value);
      const patent = result.patents?.find((item) => item.number === number);
      const source = result.sources.find((item) => item.number === number);
      const isPatent = label?.trim() === "专利" || label?.trim() === "发明" ||
        (label?.trim() !== "资料" && !result.sources.some((item) => item.number === number));
      return patent && isPatent
        ? { value: String(add(patent)), patent: true, resolved: true }
        : source && !isPatent
          ? { value: String(addSource(source)), patent: false, resolved: true }
          : { value: value.trim(), patent: false, resolved: false };
    });
    if (!rewritten.some((item: { resolved: boolean }) => item.resolved)) return match;
    const patentLabel = label?.trim() === "发明" ? "发明" : "专利";
    if (rewritten.every((item: { patent: boolean }) => item.patent))
      return `[${patentLabel}${rewritten.map((item: { value: string }) => item.value).join(",")}]`;
    if (rewritten.every((item: { patent: boolean }) => !item.patent))
      return `[${label || ""}${rewritten.map((item: { value: string }) => item.value).join(",")}]`;
    // 混合裸编号需分开标识，避免重编号后与知识库的 [1] 混淆。
    return rewritten.map((item: { value: string; patent: boolean }) =>
      `[${item.patent ? patentLabel : label || ""}${item.value}]`,
    ).join("");
  });
  // 无编号但明确提及公开号/名称的回答也按正文首次出现顺序列出。
  const remaining = (result.patents || []).filter((p) => !numbers.has(p.number));
  const position = (patent: PatentEvidence) => {
    const locations = [patent.docNumber, patent.docNumber.match(/\d{7,13}/)?.[0], patent.title]
      .filter((value): value is string => !!value)
      .map((value) => answer.indexOf(value)).filter((index) => index >= 0);
    return locations.length ? Math.min(...locations) : Infinity;
  };
  remaining.sort((a, b) => position(a) - position(b)).forEach(add);
  const sourcePosition = (source: RagSource) => {
    const index = answer.indexOf(source.title);
    return index >= 0 ? index : Infinity;
  };
  result.sources.filter((source) => !sourceNumbers.has(source.number))
    .sort((a, b) => sourcePosition(a) - sourcePosition(b)).forEach(addSource);
  return {
    answer: content,
    result: {
      ...result,
      patents: ordered,
      sources: orderedSources,
      ...(content !== answer || result.fallbackAnswer ? { fallbackAnswer: content } : {}),
    },
  };
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";
  const parts = (content as { parts?: Array<{ type?: string; text?: string }> })
    .parts;
  return Array.isArray(parts)
    ? parts
        .filter((part) => part.type === "text")
        .map((part) => part.text || "")
        .join("")
    : "";
}

/** 兼容旧追问：沿当前会话的消息顺序恢复来源，不从其他会话借用证据。 */
export function restoreCitationSources(
  messages: Array<{ id?: string; role: string; content: unknown }>,
  records: Record<string, RagResult>,
) {
  const restored = { ...records };
  let previous: RagResult | undefined;
  const knownPatents = new Map<string, PatentEvidence>();
  let question = "";
  for (const message of messages) {
    if (message.role === "user") question = messageText(message.content);
    if (message.role !== "assistant" || !message.id) continue;
    const record = records[message.id];
    const empty: RagResult = {
      status: "disabled",
      sources: [],
      query: "",
      context: "",
    };
    const answer = record?.fallbackAnswer || messageText(message.content) || "";
    if (!answer) continue;
    const completed = completeCitationSources(
      answer,
      { ...(record || empty), question: record?.question || question },
      previous,
      [...knownPatents.values()],
    );
    if (
      record ||
      completed.sources.length ||
      completed.patents?.length ||
      completed.notices?.length
    )
      restored[message.id] = renumberQaCitations(answer, completed).result;
    if (completed.sources.length || completed.patents?.length)
      previous = completed;
    // 原始历史证据只用于明确号码/标题的恢复，不能用它跨轮猜测引用编号。
    for (const patent of [
      ...(record?.patents || []),
      ...(completed.patents || []),
    ]) {
      const old = knownPatents.get(patent.id);
      knownPatents.set(
        patent.id,
        !patent.material && old?.material
          ? { ...patent, material: old.material, reading: old.reading }
          : patent,
      );
    }
  }
  return restored;
}
