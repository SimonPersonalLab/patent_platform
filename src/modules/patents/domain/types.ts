export interface PatentItem {
  passage?: import("@/modules/patent-search/contracts/exploration").Passage;
  id: string;
  title: string;
  applicant: string;
  publicationNumber: string;
  kind?: string;
  publicationDate: string;
  abstract: string;
  retrievalRouteIds?: string[];
}
