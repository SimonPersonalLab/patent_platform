import { estimateTokenCount } from "tokenx";

/** 与 Mastra 同类的多语言估算，加25%余量；不是供应商分词器的精确计数。 */
export const tokenBudget = (text: string) =>
  Math.ceil(estimateTokenCount(text) * 1.25);

export class QaInputBudgetError extends Error {
  readonly code = "qa_input_budget_exceeded";
}

export function fitTokenBudget(text: string, limit: number) {
  if (tokenBudget(text) <= limit) return text;
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tokenBudget(characters.slice(0, middle).join("")) <= limit)
      low = middle;
    else high = middle - 1;
  }
  return characters.slice(0, low).join("");
}

export function getQaInputBudget() {
  const integer = (key: string, fallback: number, min: number) => {
    const value = Number(process.env[key]);
    return Number.isSafeInteger(value) && value >= min ? value : fallback;
  };
  const context = integer("QA_CONTEXT_TOKENS", 32768, 8192);
  const output = integer("QA_OUTPUT_TOKENS", 4096, 256);
  // 包含工具 schema 和供应商协议开销；最终 prompt 钩子无法读取工具 schema。
  const overhead = integer("QA_PROTOCOL_RESERVE_TOKENS", 8192, 4096);
  if (output + overhead >= context)
    throw new Error("问答输入预算配置无效：输出及协议预留必须小于上下文上限。");
  return {
    context,
    output,
    overhead,
    input: context - output - overhead,
    evidence: Math.min(
      integer("QA_EVIDENCE_TOKENS", 6000, 512),
      Math.floor((context - output - overhead) / 2),
    ),
  };
}

/** 按完整用户轮次移除最旧历史，不拆散 tool-call/result，不修改持久化原文。 */
export function boundQaPrompt<T extends { role: string; content: unknown }>(
  prompt: T[],
) {
  const budget = getQaInputBudget();
  const result = [...prompt];
  const size = () => tokenBudget(JSON.stringify(result));
  while (size() > budget.input) {
    const users = result.flatMap((message, index) =>
      message.role === "user" ? [index] : [],
    );
    if (users.length < 2)
      throw new QaInputBudgetError(
        "当前问题及必要资料超出问答输入预算，请缩小问题范围或分段提问。原始资料仍完整保留。",
      );
    const start = result.findIndex((message) => message.role !== "system");
    const end = users[1];
    // 系统提示和观察记忆保持；工具消息随所属旧轮次整体移除。
    for (let index = end - 1; index >= start; index--)
      if (result[index].role !== "system") result.splice(index, 1);
  }
  return result;
}
