export interface ReportSearchInfo {
  formula: string;
  formulaHits?: number;
  semanticInputs: Array<{ label?: string; text: string }>;
  connector?: "AND" | "OR";
  semanticHits?: number;
  semanticNote?: string;
  overlap?: string;
  scope: string[];
}

export interface ReportData {
  proposalName: string;
  evaluationConfirmed?: boolean;
  evaluationAutomatic?: boolean;
  isUsedOnProduct?: boolean;
  enforceability?: string;
  isStandardEssentialPatent?: boolean;
  applicationType?: string;
  reviewStatus?: string;
  searchDate?: string;
  ipcList: Array<{ code: string }>;
  generatedFormula: string;
  searchInfo?: ReportSearchInfo;
  searchResults: Array<{
    id: string;
    scopeId?: string;
    scopeLabel?: string;
    reviewScope?: string;
    title: string;
    applicant: string;
    publicationNumber: string;
    publicationDate: string;
    relevance: number;
    similarities: string;
    differences: string;
    category: "X" | "Y" | "A" | "REVIEW_REQUIRED";
  }>;
  standardAdaptation: boolean;
  vehicleApplication: boolean;
  usageProspect: string;
  authorizationProspect: string;
  proposalGrade: string;
  conclusion: string;
}
