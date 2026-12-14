/** 正文只是候选稿，后续仍须完成独立事实和数值复核。 */
export const candidateTextInstructions = "直接输出完整章节正文，自然段之间换行，不附加解释、JSON字段或优化依据。若原稿整体无关或无法消解核心事实冲突，只输出【不通过】及具体理由。";
export function decodeCandidateText(text: string) {
  if (text.startsWith("【不通过】")) return { approved: false, issues: [text.slice(5).trim()], paragraphs: [] };
  // 模型的元说明、未结束推理和代码不能充当章节正文。
  if (/<\/?think\b|```|^(?:好的|抱歉|对不起|无法|以下是|优化(?:结果|建议|后的))/.test(text)) return undefined;
  return { approved: true, issues: [], paragraphs: text.split(/\n\s*\n/).filter(Boolean).map(text => ({ text })), optimizationBasis: [] };
}

export const reviewTextInstructions = `使用以下纯文本复核协议，字段名及标记逐字输出，每个字段独占一行。布尔值只能为 true 或 false，缺省引用填 null；引文及理由可以换行，但不得包含协议标记。不要输出章节正文或泛泛的“审核通过”。
【复核完成】
onlyCosmetic: false
issueCount: 0
quantityCount: 0
若有实质改进，可增加一个【改进】块，字段依次为 type、sourceQuote、suggestionQuote，末尾【/改进】；type 为 logic/register/completeness。
每条问题用【问题】和【/问题】包围，字段依次为 type、sourceQuote、suggestionQuote、reason。type只能取unsupportedAddition、changedFact、omittedFact、solutionConflict、backgroundGap、coherenceGap、colloquialGap、completenessGap、missingInformation。issueCount 必须等于实际问题块数，没有问题填0。
每条数值核验用【数值】和【/数值】包围，字段依次为 candidateId、sourceId、status、sameObject、sameConditions、sameMeaning、reason。status 为 supported/unsupported/uncertain。quantityCount 必须等于实际数值块数且覆盖输入全部候选，没有数值填0。
最后输出【/复核完成】。不能遗漏任何字段，问题或数值存在时不得填写0。所有引文为逐字原文；问题及改进引文最长300字，理由最长1000字。没有改进不输出【改进】块；没有问题和数值时不输出对应块，但issueCount和quantityCount仍必须填0。只输出该协议，不输出JSON或“审核通过”等额外说明。`;

function fields(text: string, names: string[]) {
  const values: Record<string, unknown> = {};
  let remaining = text.trim();
  for (let i = 0; i < names.length; i++) {
    const prefix = new RegExp(`^${names[i]}\\s*[:：]\\s*`);
    const match = prefix.exec(remaining);
    if (!match) throw new Error("复核文本字段缺失或顺序错误");
    remaining = remaining.slice(match[0].length);
    const next = i + 1 < names.length ? new RegExp(`\\r?\\n${names[i + 1]}\\s*[:：]`).exec(remaining) : null;
    if (i + 1 < names.length && !next) throw new Error("复核文本字段不完整");
    const value = remaining.slice(0, next?.index ?? remaining.length).trim();
    values[names[i]] = value === "null" ? null : ["onlyCosmetic", "sameObject", "sameConditions", "sameMeaning"].includes(names[i])
      ? value === "true" ? true : value === "false" ? false : value : value;
    remaining = next ? remaining.slice(next.index).trim() : "";
  }
  return values;
}

export function decodeReviewText(text: string) {
  try {
    const root = /^【复核完成】\s*([\s\S]*?)\s*【\/复核完成】$/.exec(text);
    if (!root) return undefined;
    let body = root[1];
    const blocks: Record<string, Record<string, unknown>[]> = { 改进: [], 问题: [], 数值: [] };
    const names: Record<string, string[]> = {
      改进: ["type", "sourceQuote", "suggestionQuote"],
      问题: ["type", "sourceQuote", "suggestionQuote", "reason"],
      数值: ["candidateId", "sourceId", "status", "sameObject", "sameConditions", "sameMeaning", "reason"],
    };
    body = body.replace(/【(改进|问题|数值)】([\s\S]*?)【\/\1】/g, (_all, kind: string, value: string) => {
      blocks[kind].push(fields(value, names[kind]));
      return "";
    });
    const header = fields(body, ["onlyCosmetic", "issueCount", "quantityCount"]);
    if (!/^\d+$/.test(String(header.issueCount)) || !/^\d+$/.test(String(header.quantityCount)) ||
      Number(header.issueCount) !== blocks.问题.length || Number(header.quantityCount) !== blocks.数值.length || blocks.改进.length > 1) return undefined;
    return { onlyCosmetic: header.onlyCosmetic, confirmedImprovement: blocks.改进[0] ?? null,
      blockingIssues: blocks.问题, quantityChecks: blocks.数值 };
  } catch { return undefined; }
}
