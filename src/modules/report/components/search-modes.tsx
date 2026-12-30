"use client";

import { Fragment, useRef } from "react";
import { RotateCcw, Trash2, X } from "lucide-react";
import { vectorScopeLabel } from "../domain/feature-input";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import type { Exploration } from "@/modules/patent-search/contracts/exploration";
import type { FormulaLabels } from "@/modules/patent-search/contracts/agent";

export function SearchInputs({ value, formula, labels: current, disabled, onChange, onVectors, exact, onDetach }: {
  exact: boolean;
  onDetach: () => void;
  onVectors: (labels: FormulaLabels) => void;
  value: Exploration; formula: string; labels?: FormulaLabels; disabled: boolean;
  onChange: (value: Exploration) => void;
}) {
  const manualInput = useRef<HTMLTextAreaElement>(null);
  const detached = current && current.formula !== formula.trim();
  const visible = current?.features.filter(item => item.vectorText !== null) ?? [];
  const changed = current?.features.some(item => item.vectorText !== undefined && item.vectorText !== item.title);
  const combined = current?.connector === "AND" && current.features.length > 1;
  const sharedScope = combined || detached ? vectorScopeLabel(formula) : "";
  const update = (changes: Partial<Exploration>) => onChange({ ...value, ...changes });
  function changeInput(vectorText: string | null | undefined, target?: FormulaLabels["features"][number]) {
    if (!current) return;
    const features = current.features.map(item => target && item !== target ? item : { ...item, vectorText });
    onVectors({ ...current, features });
    if (features.every(item => item.vectorText === null)) requestAnimationFrame(() => manualInput.current?.focus());
  }
  return <fieldset disabled={disabled} className="min-w-0 space-y-5">
    <legend className="sr-only">检索条件</legend>
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-sm @md/search-workbench:grid-cols-[auto_minmax(0,1fr)_auto]">
      <label className="col-span-full font-medium @md/search-workbench:col-span-1 @md/search-workbench:mr-2" htmlFor="common-ipc">附加 IPC 范围</label>
      <input id="common-ipc" className="h-10 min-w-0 rounded-lg border bg-card px-3" value={value.ipc}
        maxLength={500} placeholder="可选，多个分类号用空格分隔" onChange={event => update({ ipc: event.target.value })} />
      <select className="h-10 rounded-lg border bg-card px-2" aria-label="附加 IPC 匹配方式" value={value.ipcPolicy}
        onChange={e => update({ ipcPolicy: e.target.value as Exploration["ipcPolicy"] })}>
        <option value="strict">严格限定</option><option value="prefer">优先匹配</option><option value="off">不限定</option>
      </select>
    </div>
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="semantic-input-title" className="text-sm font-medium">语义检索输入</h3>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {detached && visible.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={onDetach}>解除特征关联</Button>}
          {changed && <Button type="button" size="sm" variant="ghost" className="px-2 text-primary" disabled={exact}
            aria-label="重置语义检索输入" onClick={() => changeInput(undefined)}><RotateCcw />重置</Button>}
          {(visible.length > 0 || value.semanticText) && <Button type="button" size="sm" variant="ghost"
            className="px-2 text-muted-foreground hover:text-destructive" aria-label="清空语义检索输入" disabled={exact}
            onClick={() => {
              if (visible.length) changeInput(null);
              else { update({ semanticText: "" }); manualInput.current?.focus(); }
            }}><Trash2 />清空</Button>}
        </div>
      </div>
      {current && visible.length ? <div className="space-y-2 rounded-2xl border border-input bg-card p-3 sm:p-4" role="group" aria-labelledby="semantic-input-title">
        {visible.map((feature, index) => {
          const scope = combined || detached ? "" : vectorScopeLabel(feature.formula || "");
          return <Fragment key={feature.featureId || feature.label}>
            {index > 0 && <p className="pl-1 font-mono text-xs font-semibold text-primary">{current.connector}</p>}
            <div className="flex items-start gap-1.5 sm:gap-3">
              <span className="mt-2 shrink-0 rounded-md bg-primary/10 px-2 font-mono text-xs font-semibold leading-6 text-primary">{feature.label}</span>
              <div className="min-w-0 flex-1">
                <Textarea aria-label={feature.label + " 语义检索输入"} rows={1} maxLength={2000}
                  className="min-h-10 resize-y rounded-lg px-3 py-2 leading-6 shadow-none"
                  value={feature.vectorText ?? feature.title} disabled={exact}
                  placeholder="输入技术特征或技术核心内容"
                  onChange={e => changeInput(e.target.value, feature)} />
                {!!feature.preferredIpc?.length && <p className="mt-1 text-xs text-muted-foreground">IPC 优先匹配　{feature.preferredIpc.join("、")}</p>}
                {scope && <p className="mt-1 text-xs text-muted-foreground">IPC 严格限定　{scope}</p>}
              </div>
              <Button type="button" variant="ghost" size="icon-sm" className="mt-1 shrink-0 text-muted-foreground hover:text-destructive"
                aria-label={`删除 ${feature.label} 语义输入`} title="删除此项" disabled={exact} onClick={() => changeInput(null, feature)}><X /></Button>
            </div>
          </Fragment>;
        })}
        {sharedScope && <p className="border-t pt-2 text-xs text-muted-foreground">共同 IPC 范围　{sharedScope}</p>}
      </div> : <>
        <Textarea ref={manualInput} id="semantic-query" aria-labelledby="semantic-input-title" rows={3} maxLength={120000} value={value.semanticText} disabled={exact}
          className="min-h-28 resize-y rounded-2xl bg-card px-3 py-4 leading-7 shadow-none sm:px-5 md:text-base"
          placeholder="输入技术特征或技术核心内容"
          onChange={e => update({ semanticText: e.target.value })} />
        {value.semanticText.length > 4000 && <p className="text-xs text-muted-foreground">仅前 4,000 字参与语义匹配</p>}
      </>}
    </div>
  </fieldset>;
}
