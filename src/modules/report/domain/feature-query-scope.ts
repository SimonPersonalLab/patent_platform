import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";

export function queryFeatures(plan: RetrievalPlan) {
  if (plan.queryScope !== "L1") return plan.features;
  const roots = new Set(plan.targetStructure?.features.filter(feature => feature.hierarchyLevel === "L1").map(feature => feature.id));
  return plan.features.filter(feature => roots.has(feature.id));
}
