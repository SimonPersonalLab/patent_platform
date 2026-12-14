import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { recommendIPC } from "@/modules/patent-search/server/ipc/recommendation";
import { mapWithConcurrency } from "@/modules/disclosure/server/concurrency";

/** 每条技术特征独立查询同一 IPC 字典，避免把整份报告的分类号复制到所有特征。 */
export async function recommendFeatureIpc(features: RetrievalPlan["features"], disclosure: ParsedDisclosure, recommend = recommendIPC) {
  const entries = await mapWithConcurrency(features, 2, async feature => {
    const topic = [feature.text, disclosure.inventionName, disclosure.technicalField].filter(Boolean).join("\n");
    const items = await recommend(topic, 5);
    return [feature.id, items.map(item => item.code)] as const;
  });
  return new Map(entries);
}
