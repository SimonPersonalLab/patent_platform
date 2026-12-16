"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useState } from "react";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { queryFeatures } from "../domain/feature-query-scope";
import { buildFeatureTree } from "../domain/feature-tree";
import { singleRouteCombinations, suggestFeatureCombinations } from "../domain/feature-combinations";
import { featurePlanFormula, reportFeatureFormula } from "../domain/report-keyword-formula";
import { isFeatureRouteReady } from "./report-feature-search-editor";

function formulaOptions(plan: RetrievalPlan | null, formula: string) {
  if (!plan) return [{ id: "preview", label: "当前检索式", formula }];
  const { displayIds } = buildFeatureTree(plan);
  const features = queryFeatures(plan);
  return plan.routes.map(route => ({
    id: route.id,
    label: route.purpose === "TOPIC" ? "原始关键词" : displayIds.get(route.featureId || "") || route.label,
    formula: isFeatureRouteReady(route, features) ? reportFeatureFormula(route) : "",
  }));
}

export function ReportFormulaPicker({ plan, formula, disabled, onConfirm, newTab = false }: {
  plan: RetrievalPlan | null;
  formula: string;
  disabled: boolean;
  newTab?: boolean;
  onConfirm: (formula: string) => void;
}) {
  const [selected, setSelected] = useState<string[] | null>(null);
  const [connector, setConnector] = useState<"OR" | "AND">("OR");
  const routes = formulaOptions(plan, formula);
  const single = plan?.routes.length === 1 && routes[0].formula
    ? singleRouteCombinations(plan.routes[0]) : undefined;
  const options = single?.options ?? routes;
  const available = options.filter(option => option.formula).map(option => option.id);
  const chosen = available.filter(id => selected?.includes(id));
  const suggestions = single?.suggestions ?? (selected && plan ? suggestFeatureCombinations(plan, options) : []);
  const combined = !chosen.length ? "" : single ? single.combine(chosen, connector) : plan
    ? featurePlanFormula({ routes: plan.routes.filter(route => chosen.includes(route.id)) }, connector)
    : formula;
  let issue = "";
  if (combined) {
    try { validateWorkbenchFormula(combined); }
    catch (cause) { issue = cause instanceof Error ? cause.message : "请检查所选检索式"; }
  }

  return (
    <Dialog open={selected !== null} onOpenChange={open => {
      if (open) setConnector(single ? "AND" : "OR");
      setSelected(open ? available : null);
    }}>
      <DialogTrigger asChild>
        <Button type="button" disabled={disabled || !available.length} variant={newTab ? "outline" : "default"}>
          {newTab ? "组合检索式并应用" : "生成检索式"}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85dvh] min-w-0 flex-col gap-4 overflow-y-auto p-5 sm:max-w-2xl sm:p-6"
        onCloseAutoFocus={event => {
          const heading = document.getElementById("patent-query-title");
          if (heading) { event.preventDefault(); heading.focus(); }
        }}>
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>选择检索式</DialogTitle>
          <DialogDescription>{newTab ? "确认后在新标签页打开专利检索，可继续修改检索条件。" : "确认后将所选检索式带入专利检索，可继续修改检索条件。"}</DialogDescription>
        </DialogHeader>
        {suggestions.length > 0 && (
          <div role="group" aria-label="推荐组合" className="space-y-2">
            <p className="text-sm font-medium">推荐组合</p>
            <p className="text-xs leading-5 text-muted-foreground">{single
              ? "按词组选择检索范围，保留组内同义词和已启用的 IPC。"
              : "点击组合可同时检索两项或三项特征。可继续勾选或修改连接方式。"}</p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map(({ ids, label, reason }) => {
                const active = connector === "AND" && chosen.length === ids.length && ids.every(id => chosen.includes(id));
                return <Button key={JSON.stringify(ids)} type="button" size="sm" title={reason} aria-pressed={active}
                  className="h-auto min-h-8 max-w-full whitespace-normal text-xs [overflow-wrap:anywhere]"
                  variant={active ? "default" : "outline"}
                  onClick={() => { setSelected(ids); setConnector("AND"); }}>
                  {label}
                </Button>;
              })}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-3">
            {available.length > 1 && <Button type="button" size="sm" variant="outline"
              onClick={() => setSelected(chosen.length === available.length ? [] : available)}>
              {chosen.length === available.length ? "取消全选" : "全选"}
            </Button>}
            <span role="status" className="text-muted-foreground">已选 {chosen.length} 条</span>
          </div>
          {available.length > 1 && <label className="flex items-center gap-2">
            连接方式
            <select value={connector} onChange={event => setConnector(event.target.value === "AND" ? "AND" : "OR")}
              className="h-9 rounded-md border bg-background px-2 focus-visible:ring-2 focus-visible:ring-ring">
              <option value="OR">OR（或）</option>
              <option value="AND">AND（且）</option>
            </select>
          </label>}
        </div>
        {available.length < options.length && (
          <AlertMessage tone="warning">有 {options.length - available.length} 条检索式尚未补全，补全后才可勾选。</AlertMessage>
        )}
        <div role="group" aria-label="候选检索式" className="min-h-24 divide-y overflow-y-auto overscroll-contain rounded-lg border">
          {options.map(option => (
            <label key={option.id} className="flex cursor-pointer items-start gap-3 p-3 text-sm hover:bg-muted/50 has-checked:bg-primary/5 has-disabled:cursor-not-allowed">
              <input type="checkbox" checked={chosen.includes(option.id)} disabled={!option.formula}
                className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:ring-2 focus-visible:ring-ring"
                onChange={event => setSelected(event.target.checked ? [...chosen, option.id] : chosen.filter(id => id !== option.id))} />
              <span className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">{option.label}</span>
                <span className="block font-mono leading-6 text-muted-foreground">{option.formula || "未补全"}</span>
              </span>
            </label>
          ))}
        </div>
        {available.length > 1 && (
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-medium">组合预览</p>
            <div aria-label="组合预览" className="max-h-28 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
              {combined || "请至少选择一条检索式"}
            </div>
          </div>
        )}
        {issue && <AlertMessage tone="error">{issue}，请减少勾选项或修改检索式。</AlertMessage>}
        <DialogFooter className="flex-row justify-end">
          <DialogClose asChild><Button type="button" variant="outline">取消</Button></DialogClose>
          <Button type="button" disabled={disabled || !combined || !!issue} onClick={() => {
            setSelected(null);
            onConfirm(combined);
          }}>确认</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
