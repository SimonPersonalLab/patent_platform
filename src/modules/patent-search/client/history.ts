import type { Processor } from "@mastra/core/processors";

const legacyContinuation =
  "继续完成当前专利检索任务。请根据用户原始需求和已经获得的辅助信息，生成完整检索策略并提交用户确认。";

/** 兼容旧版误存的内部续接提示；只隐藏精确匹配，不删除用户历史。 */
export function isInternalSearchMessage(message: {
  role?: unknown;
  content?: unknown;
}) {
  if (message.role !== "user") return false;
  let content = message.content;
  if (typeof content === "string") {
    if (content.trim() === legacyContinuation) return true;
    try {
      content = JSON.parse(content);
    } catch {
      return false;
    }
  }
  if (!content || typeof content !== "object") return false;
  const record = content as Record<string, unknown>;
  const parts = Array.isArray(content) ? content : record.parts;
  if (!Array.isArray(parts)) return false;
  // 带附件或其他非文本内容的真实消息不能被隐藏。
  if (
    !parts.every(
      (part) => part?.type === "text" && typeof part.text === "string",
    )
  )
    return false;
  return (
    parts
      .map((part) => part.text)
      .join("")
      .trim() === legacyContinuation
  );
}

/** 在记忆读取完成后的模型请求上隔离旧提示，不改写或删除原始消息。 */
export const searchHistoryProcessor = {
  id: "patent-search-visible-history",
  processLLMRequest({ prompt }) {
    const visible = prompt.filter(
      (message) => !isInternalSearchMessage(message),
    );
    const lastUser = visible.findLastIndex(
      (message) => message.role === "user",
    );
    return {
      // 每次需求独立生成；保留本轮工具结果，防止上一轮技术主题混入纯日期请求。
      prompt:
        lastUser < 0
          ? visible
          : [
              ...visible
                .slice(0, lastUser)
                .filter((message) => message.role === "system"),
              ...visible.slice(lastUser),
            ],
    };
  },
} satisfies Processor;
