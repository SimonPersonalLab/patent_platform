import { Copy } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { formulaEntries, formulaTypeLabels, formulaTypes, type FormulaType } from "@/modules/patent-search/domain/formula-set";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { availableModes, reportFeatureFormula, reportFormulaSet } from "../domain/report-keyword-formula";

export function FormulaPreview({ route, displayId, disabled, copy, onChoices, onAuto }: {
  route: RetrievalPlan["routes"][number]; displayId: string; disabled: boolean;
  copy: (text: string) => void; onChoices: (choices: FormulaType[]) => void; onAuto: () => void;
}) {
  const set = reportFormulaSet(route);
  const entries = set ? formulaEntries(set) : [{ type: null, formula: reportFeatureFormula(route) }];
  const available = availableModes(route);
  const modes = set?.modes ?? [];
  return <div className="min-w-0 flex-1 space-y-2 [@media(max-height:360px)]:space-y-0.5">
    {route.formulaMode === "manual" ? <div className="flex items-center gap-2 text-xs">
      自定义检索式
      <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={onAuto}>恢复自动组合</Button>
    </div> : <div role="group" aria-label="检索式类型" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm max-sm:gap-x-2 max-sm:text-xs [@media(max-height:540px)]:gap-x-2 [@media(max-height:540px)]:text-xs">
      <span className="text-muted-foreground max-sm:sr-only [@media(max-height:540px)]:sr-only">检索式类型</span>
      {formulaTypes.map(type => <label key={type} className="flex min-h-7 items-center gap-1.5 has-disabled:text-muted-foreground">
        <input type="checkbox" className="size-4 accent-primary" checked={modes.includes(type)}
          disabled={disabled || !available.includes(type)}
          onChange={event => onChoices(event.target.checked ? [...modes, type] : modes.filter(item => item !== type))} />
        {formulaTypeLabels[type]}
      </label>)}
    </div>}
    <div className="max-h-[min(20dvh,11rem)] divide-y overflow-y-auto overscroll-contain rounded-lg border bg-muted/20 [@media(max-height:540px)]:max-h-[13dvh]">
      {entries.map(({ type, formula }, index) =>
        <div key={type ?? "manual"} className="flex min-w-0 items-start gap-2 px-2 py-1.5">
          {type && <span className="w-20 shrink-0 py-1 text-xs text-muted-foreground max-sm:w-16">{formulaTypeLabels[type]}</span>}
          <textarea className="field-sizing-content min-h-6 min-w-0 flex-1 resize-none bg-transparent py-0.5 font-mono text-sm leading-5"
            rows={1} readOnly aria-label={displayId + (index && type ? " " + formulaTypeLabels[type] : "") + " 检索式"} value={formula} />
          {type && <button type="button" aria-label={"复制" + formulaTypeLabels[type] + "检索式"} className="p-1 text-muted-foreground hover:text-primary"
            onClick={() => copy(formula)}><Copy className="size-4" /></button>}
        </div>)}
    </div>
  </div>;
}
