import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { recommendIPC } from "@/modules/patent-search/server/ipc/recommendation";
import type { IpcEvidence } from "@/modules/patent-search/server/ipc/rank";
import { trialSearch } from "@/modules/patent-search/server/search/recommendation-corpus";
import { operationSignal } from "@/infrastructure/operations/cancellation";
import { mapWithConcurrency } from "@/modules/disclosure/server/concurrency";

type Concepts = NonNullable<RetrievalPlan["routes"][number]["concepts"]>;
type Review = NonNullable<RetrievalPlan["routes"][number]["initialRecommendation"]>;
type Focus = { keywords: string[]; concepts?: Concepts; groups: string[][]; onReview: (review: Review) => void };

/** 每条技术特征独立查询同一 IPC 字典，避免把整份报告的分类号复制到所有特征。 */
export async function recommendFeatureIpc(features: RetrievalPlan["features"], disclosure: ParsedDisclosure, recommend = recommendIPC, focus?: Map<string, Focus>) {
  const entries = await mapWithConcurrency(features, 2, async feature => {
    const topic = [feature.text, disclosure.inventionName, disclosure.technicalField].filter(Boolean).join("\n");
    const context = focus?.get(feature.id);
    const concepts = context?.concepts || [];
    const combination = concepts.filter(item => ["技术对象", "技术手段", "核心部件", "具体结构"].includes(item.role))
      .map(item => item.term).join(" ").slice(0, 400);
    const keywords = context?.keywords.length ? context.keywords : [feature.text];
    let evidence: IpcEvidence[] = [];
    const items = await recommend(topic, 5, {
      keywords, objectMethod: combination || undefined, onEvidence: rows => { evidence = rows; },
    });
    if (context && evidence.length) {
      const trials = await trialSearch(context.groups, items[0]?.code, operationSignal());
      context.onReview({ trials, items: items.flatMap(({ code, description }) => {
        const row = evidence.find(item => item.code === code);
        return row ? [{ code, description: description.slice(0, 500), evidence: row }] : [];
      }) });
    }
    return [feature.id, items.map(item => item.code)] as const;
  });
  return new Map(entries);
}
