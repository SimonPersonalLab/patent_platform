import { z } from "zod";
import type { RagResult } from "../qa/contracts/rag";
import type { SearchStrategy } from "../patent-search/contracts/agent";

export const agentModeSchema = z.enum([
  "auto",
  "qa",
  "search",
  "report",
  "disclosure",
]);
export type AgentMode = z.infer<typeof agentModeSchema>;

export const conversationTypeSchema = z.enum([
  "analysis",
  "qa",
  "search",
  "report",
  "disclosure",
  "search_formula",
]);
export type ConversationType = z.infer<typeof conversationTypeSchema>;

export type AgentEvent =
  | { type: "conversation"; conversationId: string; title: string }
  | { type: "text-delta"; content: string }
  | { type: "text-replace"; content: string }
  | { type: "rag-sources"; data: RagResult }
  | { type: "plan"; steps: Array<{ id: string; title: string }> }
  | { type: "tool-start"; tool: string; label: string }
  | { type: "tool-result"; tool: string; summary: string }
  | {
      type: "approval-required";
      runId: string;
      toolCallId: string;
      strategy: SearchStrategy;
    }
  | { type: "search-results"; data: unknown }
  | { type: "error"; code: string; message: string; retryable: boolean }
  | { type: "done"; status: string };
