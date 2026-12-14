import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";

/** 层级编号只用于展示；来源、关系和检索仍引用稳定的特征 ID。 */
export function buildFeatureTree(plan: RetrievalPlan) {
  const rows = new Map(plan.targetStructure?.features.map(row => [row.id, row]) || []);
  const items = plan.features.map(feature => ({ feature, structured: rows.get(feature.id), route: plan.routes.find(route => route.featureId === feature.id) }));
  const assigned = new Set<string>();
  const roots = items.filter(item => item.structured?.hierarchyLevel === "L1").map((item, index) => {
    const number = String(index + 1).padStart(2, "0");
    assigned.add(item.feature.id);
    const children = items.filter(child => child.structured?.hierarchyLevel === "L2" && child.structured.parentFeatureId === item.feature.id).map((child, childIndex) => {
      assigned.add(child.feature.id);
      return { ...child, displayId: `L2-${number}-${String(childIndex + 1).padStart(2, "0")}` };
    });
    return { ...item, displayId: `L1-${number}`, children };
  });
  const unassigned = items.filter(item => !assigned.has(item.feature.id)).map((item, index) => ({ ...item, displayId: `待分层-${String(index + 1).padStart(2, "0")}` }));
  const displayIds = new Map([...roots.flatMap(root => [root, ...root.children]), ...unassigned].map(item => [item.feature.id, item.displayId]));
  return { roots, unassigned, displayIds };
}

/** 仅替换说明文字中的特征引用，不改写特征正文、原文引用或内部关联。 */
export function formatFeatureReferences(text: string, displayIds: Map<string, string>) {
  return text.replace(/\bF\d+\b/g, id => displayIds.get(id) || "未定位特征");
}
