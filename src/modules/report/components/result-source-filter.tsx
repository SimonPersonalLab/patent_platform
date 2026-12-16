"use client";

import { filterResultSources, methodLabels, type ResultFilter, type ResultSource } from "../domain/result-sources";

const short = (text: string) => text.length > 50 ? text.slice(0, 49) + "…" : text;
const selectClass = "h-9 min-w-0 w-full rounded-lg border bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export function ResultSourceFilter({ sources, value, onChange, disabled }: {
  sources: ResultSource[];
  value: ResultFilter;
  disabled?: boolean;
  onChange: (filter: ResultFilter) => void;
}) {
  if (sources.length < 2) return null;
  const methods = [...new Set(sources.map(source => source.method))];
  const features = new Map(sources.filter(source => source.featureId).map(source => [source.featureId!, source]));
  const separateFeatures = features.size > 1 && features.size < sources.length;
  const options = filterResultSources(sources, { method: value.method, featureId: value.featureId });
  const selected = options.find(source => source.id === value.routeId);
  const reset = Boolean(value.method || value.featureId || value.routeId);
  return (
    <div role="group" aria-label="按检索来源筛选" className="min-w-0 space-y-2.5 text-sm">
      <div className="flex min-w-0 flex-wrap items-end gap-3">
        {methods.length > 1 && <label className="min-w-0 flex-[1_1_9rem] space-y-1">
          <span className="block text-xs text-muted-foreground">检索方式</span>
          <select className={selectClass} value={value.method ?? ""} disabled={disabled}
            onChange={event => onChange({ method: event.target.value as ResultFilter["method"] || undefined })}>
            <option value="">全部方式</option>
            {methods.map(method => <option key={method} value={method}>{methodLabels[method]}</option>)}
          </select>
        </label>}
        {separateFeatures && <label className="min-w-0 flex-[2_1_12rem] space-y-1">
          <span className="block text-xs text-muted-foreground">技术特征</span>
          <select className={selectClass} value={value.featureId ?? ""} disabled={disabled}
            onChange={event => onChange({ method: value.method, featureId: event.target.value || undefined })}>
            <option value="">全部特征</option>
            {[...features].filter(([id]) => sources.some(source => source.featureId === id && (!value.method || source.method === value.method)))
              .map(([id, source]) => <option key={id} value={id}>{source.label} {short(source.title)}</option>)}
          </select>
        </label>}
        {sources.some(source => source.label) && <label className="min-w-0 flex-[3_1_16rem] space-y-1">
          <span className="block text-xs text-muted-foreground">{!separateFeatures && features.size ? "技术特征与检索式" : "检索式"}</span>
          <select className={selectClass} value={value.routeId ?? ""} disabled={disabled}
            onChange={event => onChange({ ...value, routeId: event.target.value || undefined })}>
            <option value="">全部检索式</option>
            {options.map(source => <option key={source.id} value={source.id}>
              {source.label} {short(source.title)} {short(source.formula || methodLabels[source.method])}
            </option>)}
          </select>
        </label>}
        {reset && <button type="button" disabled={disabled} className="h-9 text-sm font-medium text-primary hover:underline disabled:opacity-60"
          onClick={() => onChange({})}>清除来源筛选</button>}
      </div>
      {selected && <div className="space-y-1 border-l-2 border-primary/50 pl-3 text-xs leading-5 [overflow-wrap:anywhere]">
        <p>{selected.title || selected.label}（{methodLabels[selected.method]}）</p>
        {selected.formula && <p className="font-mono text-muted-foreground">{selected.formula}</p>}
      </div>}
    </div>
  );
}

export function ResultSourceLabels({ sources, ids }: { sources: ResultSource[]; ids?: string[] }) {
  const matches = sources.filter(source => ids?.includes(source.id));
  if (!matches.length) return null;
  return <div aria-label="命中来源" className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-primary">
    {matches.map(source => <span key={source.id} className="max-w-full [overflow-wrap:anywhere]" title={[source.title, source.formula].filter(Boolean).join("\n")}>
      {source.label && <strong className="mr-1.5 font-medium">{source.label}</strong>}
      {source.featureId && <span className="mr-1.5">{source.title.length > 16 ? source.title.slice(0, 15) + "…" : source.title}</span>}
      <span className="text-muted-foreground">{methodLabels[source.method]}</span>
    </span>)}
  </div>;
}
