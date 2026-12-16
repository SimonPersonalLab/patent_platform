import type { PatentEvidence } from "../../contracts/rag";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";

/** 推荐问题作为独立元数据保存，不混入答复正文或引注。 */
export function extractQaFollowUps(text: string) {
  const block =
    /(?:^|\n)\s*<qa_followups>\s*([\s\S]*?)(?:<\/qa_followups>|$)\s*$/i;
  const match = text.match(block);
  // 用户讨论标签或代码时，代码块中的同名文本不作为元数据。
  let fence = "";
  for (const line of text.slice(0, match?.index || 0).split("\n")) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (!marker) continue;
    if (!fence) fence = marker[1];
    else if (marker[1][0] === fence[0] && marker[1].length >= fence.length)
      fence = "";
  }
  if (match && fence) return { answer: text, questions: [] };
  let questions: unknown = [];
  if (match) {
    try {
      questions = JSON.parse(match[1]);
    } catch {
      /* 不展示格式错误的元数据。 */
    }
  }
  return {
    answer: match ? text.slice(0, match.index).trimEnd() : text,
    questions: Array.isArray(questions) ? questions : [],
  };
}

export function selectQaFollowUps(
  question: string,
  answer: string,
  suggested: unknown[],
  patents: PatentEvidence[] = [],
) {
  if (
    !answer.trim() ||
    /^(?:你好|您好|谢谢|感谢|再见|不用了|明白了)[！!。，,\s]*$/.test(
      question.trim(),
    )
  )
    return [];
  const key = (text: string) =>
    text.replace(/[\s，,。！？?!：:、]/g, "").toLowerCase();
  const seen = new Set([key(question)]);
  const valid: string[] = [];
  for (const item of suggested) {
    if (typeof item !== "string") continue;
    const value = item.trim();
    if (
      value.length < 6 ||
      value.length > 100 ||
      /[<>\n\r]|https?:|\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|(?:queryQa|readQa|recallQa)\w*Tool|工具调用|token预算|\[(?:专利|发明)\s*\d{1,3}\]/i.test(
        value,
      )
    )
      continue;
    if (seen.has(key(value))) continue;
    seen.add(key(value));
    valid.push(value);
    if (valid.length === 3) break;
  }
  // 兼容未遵循结构化附录的模型；追问承接当前回答，不声称已取得新证据。
  const [first, second] = patents.slice(0, 2).map(formatPublicationNumber);
  const defaults = first
    ? [
        `专利 ${first} 的核心权利要求是什么？`,
        `专利 ${first} 的技术方案如何具体实现？`,
        second
          ? `专利 ${first} 与 ${second} 有哪些技术差异？`
          : `专利 ${first} 有哪些潜在应用场景和实施难点？`,
      ]
    : [
        "能结合一个具体例子解释上述内容吗？",
        "实际应用上述内容时，需要注意哪些问题？",
        "能用表格梳理上述内容的关键要点吗？",
      ];
  for (const value of defaults) {
    if (valid.length === 3) break;
    if (!seen.has(key(value))) {
      seen.add(key(value));
      valid.push(value);
    }
  }
  return valid;
}
