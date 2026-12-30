"use client";

import type { ExplorationSnapshot, Passage } from "@/modules/patent-search/contracts/exploration";
import type { ReactNode } from "react";
import { formulaTypeLabels, formulaTypes, type FormulaType } from "@/modules/patent-search/domain/formula-set";
import { X } from "lucide-react";
import { filterResultSources, type ResultFilter, type ResultSource } from "../domain/result-sources";

export type SourceControls = {
  sources: ResultSource[];
  value: ResultFilter;
  onChange: (filter: ResultFilter) => void;
  disabled?: boolean;
  snapshot?: ExplorationSnapshot;
  count?: (filter: ResultFilter) => number | undefined;
  detailed?: boolean;
};

export function PassageEvidence({ passage }: { passage?: Passage }) {
  if (!passage) return null;
  const note = passage.section === "background" ? "背景引用，需核对本案方案"
    : passage.section === "partial" ? "局部用词，待核对" : "组合用词";
  return <details className="my-2 max-w-full border-l-2 border-primary/40 pl-3 text-sm leading-6 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <span className="font-medium text-foreground">{passage.location}</span> · {note} · {passage.terms.join("、")}
    </summary>
    <p className="mt-1 select-text">{passage.excerpt}</p>
  </details>;
}

function ResultLayers({ snapshot, value, onChange, disabled }: Omit<SourceControls, "sources">) {
  const layers = snapshot?.layers;
  if (!layers?.expanded) return null;
  const narrow = value.routeId || value.method || value.featureId || value.formulaType;
  const layer = value.layer ?? (narrow ? "all" : "main");
  return <div role="group" aria-label="结果范围" className="flex flex-wrap gap-x-5 gap-y-1 border-b">
    {([["main", "主结果", layers.main], ["expanded", "扩展线索", layers.expanded],
      ["all", "全部", layers.main + layers.expanded]] as const).map(([key, title, count]) =>
      <button key={key} type="button" disabled={disabled} aria-pressed={layer === key}
        className="min-h-10 border-b-2 border-transparent text-sm font-medium tabular-nums text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 aria-pressed:border-primary aria-pressed:text-primary"
        onClick={() => onChange(key === "main" ? {} : { layer: key })}>
        {title} {count.toLocaleString()}
      </button>)}
  </div>;
}

export function ResultSourceFilter({ sources, value, onChange, disabled, snapshot, detailed, count, children }: SourceControls & { children?: ReactNode }) {
  const matches = filterResultSources(sources, value);
  const first = matches[0];
  const route = value.routeId || value.featureId ? first?.formulaId ?? first?.id ?? "" : "";
  const hasText = sources.some(s => s.method !== "semantic");
  const hasMeaning = sources.some(s => s.method === "semantic");
  const mode = detailed && value.method === "both" ? "both" : !hasText && hasMeaning ? "semantic" : !hasMeaning && hasText ? "formula"
    : value.method === "semantic" ? "semantic" : value.method ? "formula"
    : value.routeId && matches.length === 1 && first?.formulaId !== value.routeId
      ? first?.method === "semantic" ? "semantic" : "formula" : "";
  const hasPairs = filterResultSources(sources, { method: "both" }).length > 0;
  const available = mode === "both" ? filterResultSources(sources, { method: "both" })
    : mode === "" ? sources : sources.filter(s => (s.method === "semantic") === (mode === "semantic"));
  const typesFor = (rows: ResultSource[], id: string) => formulaTypes.filter(type =>
    rows.some(source => (!id || (source.formulaId ?? source.id) === id) && source.method === type));
  const types = typesFor(available, route);
  const units = new Map<string, ResultSource>();
  for (const source of available) {
    const id = source.formulaId ?? source.id;
    if (!units.has(id)) units.set(id, source);
  }
  const text = (s: ResultSource) => [s.label, s.title || (!s.featureId && s.formulaId !== "solution" && s.formula)].filter(Boolean).join(" ") || "完整检索式";
  const selected = units.get(route) ?? (units.size === 1 ? available[0] : undefined);
  const singleCombo = units.size === 1 && selected?.featureId === undefined && selected?.formulaId === "unit:0";
  const nextFilter = (method: string, id: string, type: FormulaType | "" | undefined = value.formulaType) => {
    const next: ResultFilter = method === "formula" || method === "semantic" || method === "both" ? { method } : {};
    const rows = filterResultSources(sources, next);
    if (id && rows.some(source => (source.formulaId ?? source.id) === id)) next.routeId = id;
    if (detailed && type && typesFor(rows, next.routeId ?? "").includes(type)) next.formulaType = type;
    return next;
  };
  const option = (label: string, method: string, type?: FormulaType | "") => {
    const hits = count?.(nextFilter(method, route, type));
    return hits === undefined ? label : `${label}（${hits.toLocaleString()}）`;
  };
  const select = "h-10 w-full min-w-0 truncate rounded-lg border bg-card px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
  const filtered = !!(value.method || value.featureId || value.routeId || value.formulaType);
  const review = snapshot?.review;
  return <div role="group" aria-label="按检索来源筛选" className="@container/sources min-w-0 space-y-2">
    <ResultLayers snapshot={snapshot} value={value} onChange={onChange} disabled={disabled} />
    <div className={children ? "flex min-w-0 flex-wrap items-center gap-2 @min-[45rem]/sources:flex-nowrap @min-[45rem]/sources:gap-3" : "flex min-w-0 items-center gap-2"}>
      <div className={detailed
        ? "grid min-w-0 flex-[3_1_100%] grid-cols-2 gap-2 @min-[45rem]/sources:flex-[4_1_0] @min-[34rem]/sources:grid-cols-[minmax(9rem,1fr)_minmax(7rem,1.3fr)_minmax(9rem,1fr)]"
        : "grid min-w-0 flex-[3_1_100%] grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 @min-[34rem]/sources:flex-[3_1_0] @min-[34rem]/sources:grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)] @min-[34rem]/sources:gap-3"}>
        <select className={select} aria-label="检索方式" value={mode} disabled={disabled || !sources.length}
          onChange={e => onChange(nextFilter(e.target.value, route))}>
          <option value="" disabled={!hasText || !hasMeaning}>{detailed ? option("全部方式", "") : "混合检索"}</option>
          {detailed && <option value="both" disabled={!hasPairs} title="同一技术特征同时命中检索式和语义检索">{option("混合检索", "both")}</option>}
          <option value="formula" disabled={!hasText}>{option("检索式检索", "formula")}</option>
          <option value="semantic" disabled={!hasMeaning}>{option("语义检索", "semantic")}</option>
        </select>
        <select className={select + (detailed ? " @max-[34rem]/sources:col-span-2 @max-[34rem]/sources:row-start-2" : "")} aria-label="技术特征" value={singleCombo ? "" : route} disabled={disabled || !units.size || singleCombo}
          onChange={e => onChange(nextFilter(mode, e.target.value))}>
          <option value="">{singleCombo && selected
            ? text(selected) : "全部技术特征"}</option>
          {!singleCombo && [...units].map(([id, source]) => <option key={id} value={id}>{text(source)}</option>)}
        </select>
        {detailed && <select className={select} aria-label="检索式类型" value={value.formulaType ?? ""}
          disabled={disabled || !types.length} onChange={e => onChange(nextFilter(mode, route, e.target.value as FormulaType | ""))}>
          <option value="">{types.length ? option("全部类型", mode, "") : "不适用"}</option>
          {types.map(type => <option key={type} value={type}>{option(formulaTypeLabels[type], mode, type)}</option>)}
        </select>}
      </div>
      {children}
      {filtered && <button type="button" disabled={disabled} className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-primary"
        aria-label="清除来源筛选" title="清除来源筛选" onClick={() => onChange({})}><X className="size-4" aria-hidden /></button>}
    </div>
    {!children && review && (review.unavailable || (review.checked > 0 && !review.passages.some(p => p.section === "claim" || p.section === "description"))) &&
      <p role="status" className="text-xs text-muted-foreground">{review.unavailable
        ? "部分正文暂不可用，已保留检索结果。" : "暂未找到高相关的组合用词证据，建议核对原文。"}</p>}
  </div>;
}
