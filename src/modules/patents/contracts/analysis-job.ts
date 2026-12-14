import type {
  PatentParseResult,
  PatentAnalysisSummary,
} from "@/modules/patents/server/services/parse/service";

export const PATENT_JOB_TIMEOUT_MS = 300_000;
export const PATENT_JOB_CONCURRENCY = 2;
export type AnalysisEntry = {
  fileName: string;
  result: PatentParseResult;
  meta: {
    inputTextLength: number;
    analyzedTextLength: number;
    truncated: boolean;
    includedSections: string[];
    figureCount?: number;
  };
};
export type AnalysisJobView = {
  id: string;
  conversationId: string;
  status:
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "timed_out"
    | "cancelled";
  stage: string;
  error: string | null;
  deadline: string | null;
  completed: number;
  total: number;
  items: { name: string; stage: string; error: string | null }[];
  data: { analyses: AnalysisEntry[]; summary?: PatentAnalysisSummary };
};
