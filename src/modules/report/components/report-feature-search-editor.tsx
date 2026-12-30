"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, GitBranch, Layers3, FileText, X } from "lucide-react";
import { queryFeatures } from "../domain/feature-query-scope";
import { featureWarnings } from "../domain/feature-warnings";
import { buildFeatureTree, formatFeatureReferences } from "../domain/feature-tree";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { parsePatentFormula, validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { compactFeatureFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { originalPlanFormula, preferredFeatureIpc, keywordOnlyFormula, readReportFormula, reportFeatureFormula, reportKeywordLimit, reportSearchMode } from "../domain/report-keyword-formula";
import { featureResultSources, formulaLabels } from "../domain/result-sources";
import type { FormulaLabels } from "@/modules/patent-search/contracts/agent";
import { FeatureConditionsDialog } from "./feature-conditions-dialog";
import { ReportFeatureEvidence } from "./report-feature-evidence";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";

export function isFeatureRouteReady(route: RetrievalPlan["routes"][number], features: RetrievalPlan["features"]) {
  const keywordLimit = reportKeywordLimit(route);
  try {
    const formula = reportFeatureFormula(route);
    if (route.formulaMode === "manual") readReportFormula(formula, keywordLimit, true);
    else parsePatentFormula(formula);
  } catch { return false; }
  return !!features.find(feature => feature.id === route.featureId)?.text.trim() && (reportSearchMode(route) === "ipc" || route.keywords.length > 0) && route.keywords.length <= keywordLimit && route.keywords.every(word => word.length <= 100) && route.ipcCodes.length <= 10 && (reportSearchMode(route) === "keywords" || route.ipcCodes.length > 0);
}

export function isFeatureSearchReady(plan: RetrievalPlan | null) {
  if (!plan) return false;
  const features = queryFeatures(plan);
  return features.length > 0 && plan.routes.length === features.length && plan.routes.every(route => isFeatureRouteReady(route, features));
}

function FeatureInfo({ feature, structured, units = [], displayId, onText, onDelete, disabled }: {
  feature: RetrievalPlan["features"][number];
  displayId: string;
  structured?: NonNullable<RetrievalPlan["targetStructure"]>["features"][number];
  units?: NonNullable<NonNullable<RetrievalPlan["targetStructure"]>["technicalUnitReview"]>["units"];
  onText: (text: string) => void; onDelete?: () => void; disabled: boolean;
}) {
  // A single extracted unit can also be the entire feature. Show its evidence once.
  const normalizeText = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "").replace(/[。.!！?？;；]+$/u, "");
  const citationKey = (citation: { sourceId: string; quote: string }) =>
    JSON.stringify([citation.sourceId, normalizeText(citation.quote)]);
  const citations = [...new Map([
    ...(structured?.citations || []),
    ...units.flatMap(unit => unit.references),
  ].map(citation => [citationKey(citation), citation])).values()];
  return <section className="space-y-5" aria-label={displayId + " 技术特征检索"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-medium text-muted-foreground">{displayId} {structured?.hierarchyLevel === "L1" ? "一级技术特征" : structured?.hierarchyLevel === "L2" ? "二级技术特征" : "技术特征（层级待核对）"}</h3>
      {onDelete && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={disabled} onClick={onDelete}>删除该特征</Button>}
    </div>
    {structured?.sourceStatus === "USER_SUPPLIED" && <label className="block space-y-1 text-sm"><span>补充特征内容</span><Textarea aria-label={`${displayId} 补充特征内容`} value={feature.text} maxLength={2000} disabled={disabled} onChange={event => { onText(event.target.value); }} /></label>}
    {(structured || citations.length > 0) && <ReportFeatureEvidence label={displayId} citations={citations} />}
  </section>;
}

type EditorProps = {
  plan: RetrievalPlan; sourceText?: string;
  onChange: (plan: RetrievalPlan) => void;
  onRetryKeywords?: (featureId: string) => void;
  disabled?: boolean;
  stage?: "features" | "queries" | "both";
  onGenerate?: (formula: string, labels?: FormulaLabels) => void;
  submitDisabled?: boolean;
  groupAction?: React.ReactNode;
};

function FeatureSource({ label, text, feature }: {
  label: string;
  text: string;
  feature?: NonNullable<RetrievalPlan["targetStructure"]>["features"][number];
}) {
  // 仅定位可在原文中唯一匹配的引用，重复或未定位的片段保留全文展示。
  const quote = feature?.sourceStatus === "LOCATED" && feature.citations?.map(item => item.quote.trim())
    .find(value => value && text.includes(value) && text.indexOf(value) === text.lastIndexOf(value));
  const start = quote ? text.indexOf(quote) : -1;
  const highlight = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const mark = highlight.current;
    const panel = mark?.parentElement;
    if (mark && panel) panel.scrollTop = mark.offsetTop - panel.clientHeight / 3;
  }, [start, quote]);
  return <div role="region" aria-label={label + " 方案原文"} tabIndex={0}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const panel = event.currentTarget;
      panel.scrollTop = event.key === "Home" ? 0 : panel.scrollHeight;
    }}
    className="relative min-h-0 overflow-y-auto overscroll-contain px-5 py-4 text-base leading-8 whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-8 sm:py-6">
    {quote ? <>{text.slice(0, start)}<mark ref={highlight} className="rounded-sm bg-primary/15 font-medium text-foreground">{quote}</mark>{text.slice(start + quote.length)}</> : text}
  </div>;
}

function FeatureQueryList({ plan, sourceText, disabled, onChange, onGenerate, submitDisabled, groupAction, onRetryKeywords }: EditorProps) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const source = sourceText?.trim() ? sourceText : undefined;
  const [connector, setConnector] = useState<"OR" | "AND">("OR");
  const features = queryFeatures(plan);
  const tree = buildFeatureTree(plan);
  const rows = plan.routes.map(route => {
    const feature = plan.features.find(item => item.id === route.featureId);
    const label = route.purpose === "TOPIC" ? "原始关键词" : (plan.targetStructure && tree.displayIds.get(route.featureId || "")) || route.featureId || route.label;
    return { route, feature, label, ready: isFeatureRouteReady(route, features) };
  });
  const selected = rows.filter(row => row.ready && !excluded.includes(row.route.id)).map(row => row.route);
  const combined = onGenerate && selected.length ? compactFeatureFormula(originalPlanFormula({ routes: selected }, connector)) : "";
  let issue = "";
  if (combined) {
    try { validateWorkbenchFormula(combined); }
    catch (cause) { issue = cause instanceof Error ? cause.message : "请检查所选检索式"; }
  }
  const selectable = !!onGenerate && rows.length > 1;
  return <div className="@container/features space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 text-sm">
        {selectable ? <>
          <Button size="sm" type="button" variant="ghost" className="px-1.5 text-primary" disabled={disabled}
            onClick={() => setExcluded(excluded.length ? [] : rows.map(({ route }) => route.id))}>
            {excluded.length ? "全选" : "取消全选"}
          </Button>
          <span role="status" className="text-muted-foreground @max-xs/features:text-xs"><span className="@max-xs/features:sr-only">已选 </span>{selected.length} / {rows.length} 项</span>
        </> : <span className="font-medium">关键词检索式</span>}
      </div>
      <FeatureConditionsDialog plan={plan} disabled={disabled} onChange={onChange} initialId={selected[0]?.id} />
    </div>
    <div role="group" aria-label="候选检索式" className="divide-y rounded-xl border bg-card">
      {rows.map(({ route, label, feature, ready }) => {
        const keywords = keywordOnlyFormula(route);
        return <div key={route.id} id={"feature-query-" + route.id} className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-start gap-x-2 px-4 py-3 sm:px-5">
            <label className={`flex min-w-0 flex-[1_1_15rem] items-start gap-3 ${selectable && ready ? "cursor-pointer hover:bg-muted/40" : ""}`}>
              {selectable && <input type="checkbox" checked={ready && !excluded.includes(route.id)}
                aria-label={label + " " + feature?.text} disabled={disabled || !ready} className="mt-1 size-4 shrink-0 accent-primary"
                onChange={event => setExcluded(event.target.checked ? excluded.filter(id => id !== route.id) : [...excluded, route.id])} />}
              <span className="min-w-0 flex-1 space-y-1.5 text-sm leading-6 [overflow-wrap:anywhere]">
                <span className="block font-medium"><span className="mr-2 inline-block rounded-md bg-primary/10 px-2 font-mono text-xs font-semibold leading-6 text-primary">{label}</span>
                  {route.purpose !== "TOPIC" && feature?.text}</span>
                <span className="block font-mono text-muted-foreground">
                  {keywords ? compactFeatureFormula(keywords) : ready ? "仅 IPC" : "待补充关键词"}
                </span>
                {reportSearchMode(route) !== "keywords" && !!route.ipcCodes.length &&
                  <span className="block text-xs text-muted-foreground">IPC {preferredFeatureIpc(route) ? "优先匹配" : "严格限定"} · {route.ipcCodes.length} 项</span>}
              </span>
            </label>
            {source && <Dialog>
              <DialogTrigger asChild>
                <button type="button" aria-label={label + " 查看方案原文"}
                  className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                  <FileText aria-hidden className="size-3.5" />查看方案原文
                </button>
              </DialogTrigger>
              <DialogContent showCloseButton={false} aria-describedby={undefined}
                className="flex max-h-[calc(100dvh-1.5rem)] max-w-[calc(100vw-1.5rem)] flex-col gap-0 overflow-hidden rounded-xl p-0 sm:max-h-[90dvh] sm:max-w-[min(92vw,54rem)]">
                <DialogHeader className="flex-row shrink-0 items-center justify-between border-b py-3 pr-3 pl-5 sm:py-4 sm:pr-5 sm:pl-8">
                  <DialogTitle className="flex items-center gap-3">
                    <span className="rounded-md bg-primary/10 px-2 font-mono text-sm leading-6 text-primary">{label}</span>
                    方案原文
                  </DialogTitle>
                  <DialogClose asChild>
                    <Button type="button" size="icon" variant="ghost" aria-label="关闭方案原文"><X aria-hidden /></Button>
                  </DialogClose>
                </DialogHeader>
                <FeatureSource label={label} text={source}
                  feature={plan.targetStructure?.features.find(item => item.id === route.featureId)} />
              </DialogContent>
            </Dialog>}
          </div>
          {onRetryKeywords && feature && !ready && <Button type="button" size="sm" className="mb-3 ml-4" variant="outline"
            disabled={disabled} onClick={() => onRetryKeywords(feature.id)}>重新提取 {label} 关键词</Button>}
        </div>;
      })}
    </div>
    {issue && <AlertMessage tone="error">{issue}</AlertMessage>}
    {onGenerate && <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t bg-background py-3">
      {selectable && <label className="flex items-center gap-2 text-sm">
        <span className="@max-xs/features:sr-only">连接方式</span>
        <select className="h-9 rounded-lg border bg-card px-2" disabled={disabled || selected.length < 2}
          value={connector} onChange={event => setConnector(event.target.value === "AND" ? "AND" : "OR")}>
          <option value="OR">OR（或）</option><option value="AND">AND（且）</option>
        </select>
      </label>}
      {groupAction}
      <Button type="button" className="ml-auto" disabled={disabled || submitDisabled || !combined || !!issue}
        onClick={() => onGenerate(combined, formulaLabels(combined, featureResultSources({ ...plan, routes: selected }), connector))}>生成检索式</Button>
    </div>}
  </div>;
}

export function ReportFeatureSearchEditor(props: EditorProps) {
  const { plan, onChange, disabled = false, stage = "both" } = props;
  const [deletions, setDeletions] = useState<Array<{ before: RetrievalPlan; after: RetrievalPlan; label: string }>>([]);
  const tree = buildFeatureTree(plan);
  const displayText = (text: string) => formatFeatureReferences(text, tree.displayIds);
  const warnings = [...new Set(featureWarnings(plan.warnings))].filter(warning =>
    !warning.includes("未取得") || plan.routes.some(route => warning.startsWith(`${route.featureId}：`) && !route.keywords.length));
  const unmappedUnits = plan.targetStructure?.technicalUnitReview?.units.filter(unit => !unit.featureIds.length) ?? [];
  const renderFeature = ({ feature, structured, route: existingRoute, displayId }: ReturnType<typeof buildFeatureTree>["unassigned"][number], child = false) => {
    const route = existingRoute || { id: `feature-${feature.id}`, featureId: feature.id, purpose: "SEMANTIC" as const, label: feature.id, keywords: [], ipcCodes: [], keywordMatch: "any" as const, formula: "" };
      return <details key={feature.id} className="group/feature min-w-0 rounded-xl open:bg-muted/20" open={!feature.text.trim()}>
        <summary className="flex min-h-14 cursor-pointer list-none items-start gap-3 rounded-xl p-3 text-start transition-colors duration-150 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none sm:gap-4 sm:p-4 [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={child ? "font-mono text-xs font-medium tabular-nums text-muted-foreground" : "rounded-md bg-primary/10 px-2 py-1 font-mono text-xs font-semibold tabular-nums text-primary"}>{displayId}</span>
              {!child && structured?.hierarchyLevel === "L1" && <span className="text-xs text-muted-foreground">技术特征</span>}
              {structured?.sourceStatus !== "LOCATED" && <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400"><span className="size-1 rounded-full bg-current" />依据待核对</span>}
            </div>
            <p className={child ? "break-words text-sm leading-relaxed text-foreground sm:text-base" : "break-words text-base font-semibold leading-relaxed text-foreground sm:text-lg"}>{feature.text || "填写技术特征"}</p>
          </div>
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-border/70 bg-background text-muted-foreground group-open/feature:bg-primary/10 group-open/feature:text-primary"><ChevronDown aria-hidden="true" className="size-4 group-open/feature:rotate-180" /><span className="sr-only">展开或收起原文依据与编辑</span></span>
        </summary>
        <div className="mx-3 border-t border-border/60 py-4 sm:mx-4"><FeatureInfo key={route.id} feature={feature} displayId={displayId} structured={structured} units={plan.targetStructure?.technicalUnitReview?.units.filter(unit => unit.featureIds.includes(feature.id))} disabled={disabled}
        onDelete={plan.targetStructure && plan.features.length > 1 ? () => {
          const structure = plan.targetStructure!;
          const updated = { ...plan, schemeReview: undefined, structureReviewRequired: true, features: plan.features.filter(item => item.id !== feature.id), routes: plan.routes.filter(item => item.featureId !== feature.id), targetStructure: {
            ...structure, technicalUnitReview: undefined, features: structure.features.filter(item => item.id !== feature.id).map(item => item.parentFeatureId === feature.id ? { ...item, parentFeatureId: undefined, hierarchyLevel: "UNKNOWN" as const } : item), memberships: structure.memberships.filter(item => item.featureId !== feature.id),
            relations: structure.relations.filter(item => item.fromId !== feature.id && item.toId !== feature.id),
            alternatives: structure.alternatives.map(item => ({ ...item, featureIds: item.featureIds.filter(id => id !== feature.id) })).filter(item => item.featureIds.length >= 2), targets: [],
          } };
          setDeletions(previous => [
            ...(previous.length && JSON.stringify(previous[previous.length - 1].after) === JSON.stringify(plan) ? previous : []),
            { before: plan, after: updated, label: displayId },
          ]);
          onChange(updated);
        } : undefined}
        onText={text => onChange({ ...plan, schemeReview: undefined, targetStructure: plan.targetStructure ? {
          ...plan.targetStructure, technicalUnitReview: undefined,
          features: plan.targetStructure.features.map(item => item.id === feature.id ? { ...item, text, reviewStatus: "MODIFIED" as const, featureKinds: undefined, importanceCandidate: undefined, technicalDetails: undefined, featureLevel: undefined, parameters: undefined, uncertainties: undefined } : item),
          relations: plan.targetStructure.relations.filter(item => item.fromId !== feature.id && item.toId !== feature.id),
          sourceBlocks: plan.targetStructure.sourceBlocks?.map(item => item.id === `USER-${feature.id}` ? { ...item, text } : item),
          schemeGroups: plan.targetStructure.schemeGroups.map(group => ({ ...group, reviewStatus: "UNCERTAIN" as const })),
          targets: [],
        } : undefined, structureReviewRequired: true, warnings: [...(plan.warnings || []).filter(item => !item.startsWith("特征已修改")), "特征已修改，其技术关系、关键词和检索式已清除；请重新核对来源和检索条件。"].slice(-20), routes: plan.routes.map(item => item.featureId === feature.id ? { ...item, keywords: [], keywordStatus: "needs_confirmation",
            keywordGroups: undefined, keywordScopes: undefined, keywordQuery: undefined, initialTerms: undefined,
            savedKeywordFormula: undefined, formulaMode: "auto", formula: "", semanticQuery: text } : item), features: plan.features.map(item => item.id === feature.id ? { ...item, text } : item) })} /></div></details>;
  };
  return <div className="space-y-4">
    {stage !== "queries" && warnings.length ? <AlertMessage tone="warning"><details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden"><span className="flex-1">{warnings.length} 项内容待核对</span><ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" /></summary>
      <div className="mt-3 space-y-2 border-t border-amber-200/70 pt-3 leading-relaxed">{warnings.map((warning, index) => <p key={index}>{displayText(warning)}</p>)}</div>
    </details></AlertMessage> : null}
    {stage !== "queries" && <>
    {deletions.length > 0 && JSON.stringify(deletions[deletions.length - 1].after) === JSON.stringify(plan) && <AlertMessage tone="success"><div className="flex flex-wrap items-center gap-3">
      <span>已删除 {deletions[deletions.length - 1].label}</span>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => {
        const last = deletions[deletions.length - 1];
        onChange(last.before);
        setDeletions(previous => previous.slice(0, -1));
      }}>恢复删除的特征</Button>
    </div></AlertMessage>}
    <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
      <div className="flex items-center gap-3"><span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><GitBranch aria-hidden="true" className="size-5" /></span><div><h3 className="text-lg font-semibold tracking-tight">技术特征</h3><p className="mt-1 text-xs leading-relaxed text-muted-foreground">展开查看原文依据</p></div></div>
      <div className="flex flex-wrap items-center gap-2 text-xs"><span className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-muted-foreground"><Layers3 aria-hidden="true" className="size-3.5" />技术特征 <b className="font-semibold tabular-nums text-foreground">{tree.roots.length}</b></span>{tree.roots.some(root => root.children.length > 0) && <span className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-3 py-2 text-muted-foreground"><FileText aria-hidden="true" className="size-3.5" />历史二级实现 <b className="font-semibold tabular-nums text-foreground">{tree.roots.reduce((count, root) => count + root.children.length, 0)}</b></span>}</div>
    </div>
    {plan.schemeReview && <div className="space-y-1 text-sm text-muted-foreground">
      {plan.schemeReview.scopes.length > 0 && <p>{plan.schemeReview.scopes.length} 个可比对方案 · {plan.schemeReview.scopes.map(scope => scope.label).join("、")}</p>}
      {plan.schemeReview.pendingParts.length > 0 && <AlertMessage tone="warning"><details>
        <summary className="cursor-pointer">方案归属待核对（{plan.schemeReview.pendingParts.length}）</summary>
        <ul className="mt-2 space-y-1 pl-4">{plan.schemeReview.pendingParts.map(part => <li key={part.id}>{part.reason}</li>)}</ul>
      </details></AlertMessage>}
    </div>}
    {unmappedUnits.length > 0 && <AlertMessage tone="warning">
      <details>
        <summary className="cursor-pointer">{unmappedUnits.length} 个技术单元尚未关联技术特征</summary>
        <ul className="mt-2 space-y-1">{unmappedUnits.map(unit => <li key={unit.id}>{unit.id}：{unit.text}</li>)}</ul>
      </details>
    </AlertMessage>}
    <section aria-label="技术特征树" className="space-y-4">
      <ol className="space-y-4">
        {tree.roots.map(root => <li key={root.feature.id} className="min-w-0 rounded-2xl border border-border/80 bg-card p-2 shadow-sm sm:p-3">
          {renderFeature(root)}
          {!!root.children.length && <ol className="ms-4 mb-2 mt-1 space-y-1 border-s border-primary/20 ps-3 sm:ms-6 sm:ps-5">{root.children.map(child => <li className="relative before:absolute before:-start-3 before:top-7 before:h-px before:w-3 before:bg-primary/20 sm:before:-start-5 sm:before:w-5" key={child.feature.id}>{renderFeature(child, true)}</li>)}</ol>}
        </li>)}
      </ol>
      {tree.unassigned.filter(item => item.structured?.sourceStatus === "USER_SUPPLIED").map(item => <div key={item.feature.id} className="rounded-2xl border bg-card p-3">{renderFeature(item)}</div>)}
    </section>
    {plan.targetStructure && <Button type="button" variant="outline" disabled={disabled} onClick={() => {
      const structure = plan.targetStructure!;
      let index = plan.features.length + 1;
      while (plan.features.some(feature => feature.id === `F${index}`) || structure.sourceIds.includes(`USER-F${index}`)) index++;
      const id = `F${index}`, sourceId = `USER-${id}`;
      onChange({ ...plan, schemeReview: undefined, structureReviewRequired: true,
        features: [...plan.features, { id, text: "", importance: "KEY", isInnovation: false, synonyms: [] }],
        routes: [...plan.routes, { id: `feature-${id}`, featureId: id, purpose: "SEMANTIC", label: `${id} 技术特征检索`, keywords: [], keywordStatus: "needs_confirmation", keywordMatch: "any", ipcCodes: [], semanticQuery: "", formula: "" }],
        targetStructure: { ...structure, technicalUnitReview: undefined, sourceIds: [...structure.sourceIds, sourceId], sourceBlocks: [...(structure.sourceBlocks || []), { id: sourceId, text: "", locator: "用户填写的技术特征" }], features: [...structure.features, { id, text: "", type: "UNDETERMINED", sourceIds: [sourceId], citations: [], sourceStatus: "USER_SUPPLIED", hierarchyLevel: "L1", reviewStatus: "PENDING", attributionStatus: "UNRESOLVED" }], targets: [] },
      });
    }}>补充技术特征</Button>}
    </>}
    {stage !== "features" && <FeatureQueryList {...props} />}
  </div>;
}
