import { solutionRevisions } from "./solution-revisions";

export const optimizationNotNeeded = "内容较完善，无需修改。";

const logicalWording = /(?:^|[，。；：！？\n])\s*(因此|因而|所以|从而|然而|但是|然后|随后|此前|同时|此外|另外|如果|若(?!干)|只有|否则|其(?!他|中|余)|它们?|上述|该|这)/gu;

const removeListMarkers = (text: string) =>
  text.replace(/^[\t \u3000]*(?:[\d０-９]+[、）]|[\d０-９]+[.．](?![\d０-９])|[（(][\d０-９]+[）)])[\t \u3000]*/gm, "");
const normalize = (text: string) => removeListMarkers(text).replace(/[\s，。；、：！？]/gu, "");

// 仅用于比较章节建议的改动价值，正文和事实校验均使用原文。
function chapterWording(text: string): string {
  return removeListMarkers(text)
    .replace(/(^|[，。；：！？\n])[\t \u3000]*(?:(?:因此|因而|所以|从而|进而|由此|然而|但是|同时(?=[，、：])|此外|另外|综上所述)[，、：\t \u3000]*)+/gu, "$1")
    .replace(/(?<![不未尚])(?:有助于|能够|可以|可|有效(?:地)?|显著(?:地)?|明显(?:地)?|大幅(?:度)?(?:地)?)(?=有助于|能够|可以|可|有效|显著|明显|大幅|避免|防止|消除|减少|减轻|降低|提高|提升|改善|保障|保证|保持)/gu, "")
    .replace(/避免|防止|消除|减少|减轻/gu, "减少")
    .replace(/保障|保证/gu, "保证")
    .replace(/提升|提高/gu, "提高");
}

export function chapterComparisonText(text: string): string {
  return normalize(chapterWording(text));
}

export function hasMeaningfulChapterOptimization(original: string, candidate: string, reviewedImprovement = false): boolean {
  return reviewedImprovement
    ? chapterComparisonText(original) !== chapterComparisonText(candidate)
    : hasMeaningfulOptimization(chapterWording(original), chapterWording(candidate));
}

export function hasMeaningfulOptimization(original: string, candidate: string): boolean {
  const before = normalize(original);
  const after = normalize(candidate);
  if (before === after) return false;
  // 连接词或句首指代即使只改一两个字，也可能改善阅读顺序或明确上下文。
  const references = (text: string) => [...removeListMarkers(text).matchAll(logicalWording)].map(match => match[1]).join("\n");
  if (references(original) !== references(candidate)) return true;

  // 少量零散字词变化不值得展示。连续改写和大范围调整仍可进入预览。
  const changes = solutionRevisions(before, after).filter(part => part.kind !== "unchanged");
  const budget = Math.min(24, Math.max(12, Math.floor(before.length * 0.05)));
  return changes.some(part => part.text.length > 4) ||
    changes.reduce((size, part) => size + part.text.length, 0) > budget;
}
