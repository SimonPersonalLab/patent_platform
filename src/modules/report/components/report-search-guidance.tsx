"use client";

import { AlertMessage } from "@/shared/ui/alert";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildFeatureTree, formatFeatureReferences } from "../domain/feature-tree";

export function ReportWarnings({ label, messages }: { label: string; messages?: string[] }) {
  const items = [...new Set(messages?.map(text => text.trim()).filter(Boolean))];
  if (!items.length) return null;
  return (
    <AlertMessage tone="warning">
      <details open={items.length === 1}>
        <summary className="cursor-pointer font-medium">{label}（{items.length}）</summary>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {items.map(text => <li key={text}>{text}</li>)}
        </ul>
      </details>
    </AlertMessage>
  );
}

export function ReportSearchGuidance({ plan, warnings }: {
  plan?: RetrievalPlan;
  warnings?: string[];
}) {
  if (!warnings?.length) return null;
  const displayIds = plan ? buildFeatureTree(plan).displayIds : undefined;
  const visibleWarnings = warnings.map(warning => warning.startsWith("程序推荐组合超出两至三篇自动分类范围")
    ? "检索初筛涉及四篇及以上文献，请复核组合。这不代表全文比对未完成。"
    : displayIds ? formatFeatureReferences(warning, displayIds) : warning);
  return <ReportWarnings label="检索待核对项" messages={visibleWarnings} />;
}
