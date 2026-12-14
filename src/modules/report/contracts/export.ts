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
  searchResults: Array<{
    id: string;
    scopeId?: string;
    scopeLabel?: string;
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
