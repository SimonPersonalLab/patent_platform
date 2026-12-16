export interface PatentItem {
  id: string;
  title: string;
  applicant: string;
  publicationNumber: string;
  kind?: string;
  publicationDate: string;
  abstract: string;
  retrievalRouteIds?: string[];
}
