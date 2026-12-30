export interface PatentComparisonMaterial {
  contentVersion?: string;
  id: string;
  claims: string;
  description: string;
  drawings: string;
  availableSections: Array<"claims" | "description" | "drawings">;
}
