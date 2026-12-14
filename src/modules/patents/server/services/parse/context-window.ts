/** 只识别服务端明确报告的上下文溢出；400、超时、限流和输出截断不等同于输入过长。 */
export function isContextWindowError(error: unknown): boolean {
  const visited = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length && visited.size < 20) {
    const item = queue.shift();
    if (!item || typeof item !== "object" || visited.has(item)) continue;
    visited.add(item);
    const value = item as Record<string, unknown>;
    if (["context_length_exceeded", "context_window_exceeded", "input_too_long", "prompt_too_long"].includes(String(value.code || "").toLowerCase())) return true;
    const message = typeof value.message === "string" ? value.message : "";
    if (/maximum context length|context (?:length|window).{0,60}(?:exceed|limit|too long)|(?:input|prompt).{0,30}(?:too long|exceeds.{0,30}(?:token|context))|too many (?:input )?tokens|上下文.{0,20}(?:超出|超过|过长)|(?:超出|超过).{0,20}上下文/i.test(message)) return true;
    queue.push(value.cause, value.error, value.response, value.data);
  }
  return false;
}

/** 按字段顺序二分，优先在段落边界切开；所有字符完整保留，不丢弃剩余正文。 */
export function splitPatentText<T extends Record<string, string>>(input: T): [T, T] {
  const entries = Object.entries(input);
  let remaining = Math.floor(entries.reduce((sum, [, text]) => sum + text.length, 0) / 2);
  const left = {} as Record<string, string>, right = {} as Record<string, string>;
  for (const [key, text] of entries) {
    let cut = Math.min(remaining, text.length);
    if (cut > 0 && cut < text.length) {
      const paragraph = text.lastIndexOf("\n", cut - 1);
      if (paragraph >= cut / 2) cut = paragraph + 1;
    }
    left[key] = text.slice(0, cut); right[key] = text.slice(cut);
    remaining -= cut;
  }
  return [left as T, right as T];
}
