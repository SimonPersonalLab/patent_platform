export interface RagSource {
  id: string;
  number: number;
  knowledgeBaseId: string;
  knowledgeId: string;
  title: string;
  content: string;
  score: number;
}

export interface RagResult {
  readMode?: import("../server/rag/qa-read-policy").QaPatentReadMode;
  status: "disabled" | "ready" | "empty";
  query: string;
  sources: RagSource[];
  context: string;
  patents?: PatentEvidence[];
  /** 本轮实际检索返回的候选；与最终回答引用来源分开保存。 */
  retrievedPatents?: PatentEvidence[];
  notices?: string[];
  fallbackAnswer?: string;
  followUpQuestions?: string[];
  question?: string;
  turnNumber?: number;
  inheritedSources?: boolean;
}

export interface PatentEvidence {
  id: string;
  number: number;
  docNumber: string;
  country?: string;
  kind?: string;
  title: string;
  applicant: string;
  /** 旧会话可能尚未保存申请日，读取时补齐。 */
  appDate?: string;
  pubDate: string;
  abstract: string;
  material?: string;
  readScope?: "claims" | "description" | "all";
  reading?: Omit<import("../server/rag/patent-passages").PatentReading, "selected"> & {
    selected: Array<Omit<import("../server/rag/patent-passages").PatentPassage, "text">>;
  };
}

export type RagHistory = Array<{ role: "user" | "assistant"; content: string }>;
