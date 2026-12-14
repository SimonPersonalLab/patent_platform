import type { SearchStrategy } from "../patent-search/contracts/agent";

export type Strategy = SearchStrategy;
export type Approval = { runId: string; toolCallId: string; strategy: Strategy };
export type Patent = {
  id: string;
  kind?: string;
  title: string;
  docNumber?: string;
  applicant?: string;
  appDate?: string;
  pubDate?: string;
  abstract?: string;
  ipcCodes?: string[];
  matchSources?: Array<"keyword" | "semantic">;
  matchedSnippets?: Record<string, string[]>;
};
