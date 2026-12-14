"use client";

import { v4 as uuidv4 } from "uuid";
import type { Dispatch, SetStateAction } from "react";
import { toast } from "@/shared/ui/sonner";
import { appendMessageOnce } from "../../conversations/domain/chat-message-identity";
import type { Message } from "../../qa/components/chat-message";
import type { RagResult } from "../../qa/contracts/rag";
import { readLatestPatentSearchResult, type PatentSearchSnapshot } from "../../patent-search/client/result-history";
import { EMPTY_SEARCH_MESSAGE } from "../../patent-search/domain/messages";
import type { Approval, Patent } from "../contracts";

type Setter<T> = Dispatch<SetStateAction<T>>;
interface StreamOptions {
  conversationId: string | null;
  setConversationId: Setter<string | null>;
  setMessages: Setter<Message[]>;
  setApproval: Setter<Approval | null>;
  setResults: Setter<Patent[]>;
  setSearchSnapshot: Setter<PatentSearchSnapshot | null>;
  loadConversations: (id?: string) => Promise<void>;
  onConversation?: (id: string) => void;
}

// 历史检索记录只有纯文本错误，新请求把错误与已生成的正文分开保存。
export function searchError(message?: Message) {
  if (message?.role !== "assistant") return;
  return message.requestError || (/^(检索|请求)未完成：/.test(message.content) ? message.content : undefined);
}

export function clearSearchErrors(messages: Message[]): Message[] {
  return messages.flatMap(item => {
    if (!searchError(item)) return [item];
    return item.requestError && item.content ? [{ ...item, requestError: undefined }] : [];
  });
}

export function createAgentStreamConsumer({ conversationId, setConversationId, setMessages, setApproval, setResults, setSearchSnapshot, loadConversations, onConversation }: StreamOptions) {
  const consumeStream = async (response: Response) => {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("未获得智能体响应流");
    const decoder = new TextDecoder();
    let buffer = "";
    let assistantId: string | null = null;
    let currentConversationId = conversationId;
    let rag: RagResult | undefined;
    const appendText = (content: string) => {
      if (!assistantId) {
        const newAssistantId = uuidv4();
        assistantId = newAssistantId;
        setMessages((current) => appendMessageOnce<Message>(current,
          {
            id: newAssistantId,
            role: "assistant",
            content: "",
            timestamp: new Date(),
            rag,
          },
        ));
      }
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantId
            ? { ...item, content: item.content + content }
            : item,
        ),
      );
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() || "";
      for (const event of events) {
        if (!event.startsWith("data: ")) continue;
        const payload = JSON.parse(event.slice(6)) as {
          type: string;
          [key: string]: unknown;
        };
        if (
          payload.type === "conversation" &&
          typeof payload.conversationId === "string"
        ) {
          currentConversationId = payload.conversationId;
          onConversation?.(payload.conversationId);
          setConversationId(payload.conversationId);
        }
        if (
          payload.type === "text-delta" &&
          typeof payload.content === "string"
        )
          appendText(payload.content);
        if (
          payload.type === "text-replace" &&
          typeof payload.content === "string"
        ) {
          appendText("");
          const replacement = payload.content;
          setMessages((current) =>
            current.map((item) =>
              item.id === assistantId
                ? { ...item, content: replacement }
                : item,
            ),
          );
        }
        if (payload.type === "rag-sources") {
          rag = payload.data as RagResult;
          appendText("");
          setMessages((current) =>
            current.map((item) =>
              item.id === assistantId ? { ...item, rag } : item,
            ),
          );
        }
        if (payload.type === "approval-required") {
          setMessages(clearSearchErrors);
          setApproval(payload as unknown as Approval);
        }
        if (payload.type === "search-results") {
          setMessages(clearSearchErrors);
          const items = (payload.data as { items?: Patent[] }).items || [];
          setResults(items);
          setSearchSnapshot(readLatestPatentSearchResult(payload.data));
          if (items.length === 0) appendText(EMPTY_SEARCH_MESSAGE);
          const warnings = (
            payload.data as { retrieval?: { warnings?: string[] } }
          ).retrieval?.warnings;
          warnings?.forEach((message) => toast.warning(message));
        }
        if (payload.type === "error") {
          const message =
            typeof payload.message === "string"
              ? payload.message
              : "智能体执行失败";
          setApproval(null);
          if (!assistantId) appendText("");
          const failedId = assistantId;
          setMessages(current => current.map(item => item.id === failedId
            ? { ...item, requestError: `请求未完成：${message}` }
            : item));
        }
      }
    }
    if (currentConversationId) await loadConversations(currentConversationId);
  };

  return consumeStream;
}
