"use client";

import { AlertMessage } from "@/shared/ui/alert";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { buildFeatureTree, formatFeatureReferences } from "../domain/feature-tree";
import { featurePlanFormula } from "../domain/report-keyword-formula";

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

export function ReportSearchGuidance({ formula, plan, warnings = [], warningsOnly = false }: {
  formula: string;
  plan?: RetrievalPlan;
  warnings?: string[];
  warningsOnly?: boolean;
}) {
  const semantic = plan?.mode === "feature-semantic";
  const displayIds = plan && warnings.length ? buildFeatureTree(plan).displayIds : undefined;
  const fullFormula = warningsOnly ? "" : formula || (semantic ? featurePlanFormula(plan) : "");
  const visibleWarnings = warnings.map(warning => warning.startsWith("程序推荐组合超出两至三篇自动分类范围")
    ? "检索初筛涉及四篇及以上文献，请复核组合。这不代表全文比对未完成。"
    : displayIds ? formatFeatureReferences(warning, displayIds) : warning);
  const messages = visibleWarnings.length ? <ReportWarnings label="检索待核对项" messages={visibleWarnings} /> : null;
  if (!fullFormula) return messages;
  return (
    <section aria-label="完整检索式" className="min-w-0 space-y-2 rounded-xl border bg-card p-4 text-sm">
      {messages}
      <p className="text-xs text-muted-foreground">完整检索式</p>
      <div tabIndex={0} role="region" aria-label="检索式正文"
        className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words pr-2 font-mono text-sm leading-6 [overflow-wrap:anywhere]">
        {fullFormula}
      </div>
    </section>
  );
}
