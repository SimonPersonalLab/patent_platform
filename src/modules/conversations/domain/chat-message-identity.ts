/** 同一消息的多份历史快照只保留最后一份，保持首次出现的位置。无 ID 的记录各自保留。 */
export function uniqueMessagesById<T extends { id?: string }>(messages: T[]): T[] {
  const positions = new Map<string, number>();
  const result: T[] = [];
  for (const message of messages) {
    const position = message.id ? positions.get(message.id) : undefined;
    if (position !== undefined) result[position] = message;
    else {
      if (message.id) positions.set(message.id, result.length);
      result.push(message);
    }
  }
  return result;
}

/** 流式消息首次出现时插入；重复初始化不覆盖已经收到的正文。 */
export function appendMessageOnce<T extends { id: string }>(messages: T[], message: T): T[] {
  return messages.some((item) => item.id === message.id) ? messages : [...messages, message];
}
