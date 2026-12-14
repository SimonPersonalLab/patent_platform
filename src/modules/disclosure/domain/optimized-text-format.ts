/** 优化建议按自然段换行，不自动插入空白段落。 */
export function formatOptimizedText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\n[\t \u3000]*\n(?:[\t \u3000]*\n)*/g, "\n").trim();
}

const pointNumber = /^\s*(?:\d+[、．）]|\d+\.(?!\d)|[（(]\d+[）)]|[一二三四五六七八九十]+、)\s*/;

export function hasSummaryPoints(text: string): boolean {
  const lines = text.trim().split(/\n/).filter(line => line.trim());
  return lines.length > 1 && !pointNumber.test(lines[0]) &&
    lines.slice(1).every((line, index) => line.startsWith(`${index + 1}、`));
}

/** 保留模型按语义划分的要点，统一为总述加连续编号。 */
export function formatSummaryPoints(text: string, section: "beneficialEffects" | "protectionPoints"): string {
  const lines = formatOptimizedText(text).split("\n").filter(Boolean);
  if (lines.length < 2 && !pointNumber.test(lines[0] || "")) return text;
  const numberedStart = pointNumber.test(lines[0]);
  const summary = numberedStart
    ? section === "beneficialEffects" ? "本发明技术方案的有益效果如下。" : "本发明的技术关键点和欲保护点如下。"
    : lines.shift()!;
  return [summary, ...lines.map((line, index) => `${index + 1}、${line.replace(pointNumber, "")}`)].join("\n");
}
