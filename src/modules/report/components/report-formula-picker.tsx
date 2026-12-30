"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useState } from "react";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import type { FormulaLabels } from "@/modules/patent-search/contracts/agent";
import { featureResultSources, formulaLabels } from "../domain/result-sources";
import { validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { simplifyPatentFormula } from "@/modules/patent-search/domain/formula-simplifier";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { queryFeatures } from "../domain/feature-query-scope";
import { buildFeatureTree } from "../domain/feature-tree";
import { singleRouteCombinations } from "../domain/feature-combinations";
import { originalPlanFormula, reportFeatureFormula } from "../domain/report-keyword-formula";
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

export function ReportFormulaPicker({ plan, formula, disabled, onConfirm, newTab = false, triggerLabel }: {
  plan: RetrievalPlan | null;
  formula: string;
  disabled: boolean;
  newTab?: boolean;
  triggerLabel?: string;
  onConfirm: (formula: string, labels?: FormulaLabels) => void;
}) {
  const [selected, setSelected] = useState<string[] | null>(null);
  const [connector, setConnector] = useState<"OR" | "AND">("OR");
  const routes = formulaOptions(plan, formula);
  const single = plan?.routes.length === 1 && routes[0].formula
    ? singleRouteCombinations(plan.routes[0]) : undefined;
  const options = single?.options ?? routes;
  const available = options.filter(option => option.formula).map(option => option.id);
  const chosen = available.filter(id => selected?.includes(id));
  const original = !chosen.length ? "" : single ? single.combine(chosen, connector) : plan
    ? originalPlanFormula({ routes: plan.routes.filter(route => chosen.includes(route.id)) }, connector)
    : formula;
  const combined = simplifyPatentFormula(original);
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
        <Button type="button" disabled={disabled || !available.length} variant={newTab || triggerLabel ? "outline" : "default"}>
          {triggerLabel || (newTab ? "组合检索式并应用" : "生成检索式")}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85dvh] min-w-0 flex-col gap-4 overflow-y-auto p-5 sm:max-w-2xl sm:p-6"
        onCloseAutoFocus={event => {
          const heading = document.getElementById("patent-query-title");
          if (heading) { event.preventDefault(); heading.focus(); }
        }}>
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>选择检索式</DialogTitle>
          <DialogDescription>{newTab ? "确认后在新标签页打开专利检索，按特征对应的 IPC 范围检索。" : "OR 逐特征检索，AND 组合检索。两路检索均遵守各特征的 IPC 范围。"}</DialogDescription>
        </DialogHeader>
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
        {(available.length > 1 || combined !== original) && (
          <div className="min-w-0 space-y-1 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p className="font-medium">组合预览</p>
              {combined !== original && <span className="text-xs text-primary">已自动化简</span>}
            </div>
            <div aria-label="组合预览" className="max-h-28 overflow-auto rounded-md bg-muted px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
              {combined || "请至少选择一条检索式"}
            </div>
            {combined !== original && <details className="text-xs leading-5 text-muted-foreground">
              <summary className="w-fit cursor-pointer hover:text-primary">查看化简前的检索式</summary>
              <p className="mt-1 max-h-24 overflow-auto font-mono [overflow-wrap:anywhere]">{original}</p>
            </details>}
          </div>
        )}
        {issue && <AlertMessage tone="error">{issue}，请减少勾选项或修改检索式。</AlertMessage>}
        <DialogFooter className="flex-row justify-end">
          <DialogClose asChild><Button type="button" variant="outline">取消</Button></DialogClose>
          <Button type="button" disabled={disabled || !combined || !!issue} onClick={() => {
            setSelected(null);
            const sources = plan ? featureResultSources(single ? { ...plan, routes: [single.selection(chosen, connector)] } : plan)
              .filter(source => single || chosen.includes(source.id)) : [];
            onConfirm(combined, formulaLabels(combined, sources, connector));
          }}>确认</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
