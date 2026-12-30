"use client";

import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import type { ReportWorkflowContext } from "../contracts";
import { evidenceFeatures, type ManualScope } from "../domain/manual-target-categories";
import { formatClassificationExplanation } from "../domain/classification-display";

type Targets = NonNullable<ReportWorkflowContext["agentTargetClassifications"]>;

type SchemeProps = {
  state: ReportWorkflowContext;
  targets?: Targets;
  disabled: boolean;
  onConfirm: (scope: ManualScope) => void;
};

export function ManualSchemeConfirmation({ open, setOpen, ...props }: SchemeProps & {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const hasManual = props.targets?.outputs.some(output => output.manualScope);
  const pending = props.targets?.pendingParts.length;
  return <Dialog open={open} onOpenChange={setOpen}>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 p-4">
      <p className="text-sm">{hasManual && !pending
        ? "每个方案可单独设置文献类型。"
        : "方案归属待核对。请先确认评价方案，再修改专利类型。"}</p>
      <DialogTrigger asChild>
        <Button type="button" disabled={props.disabled} variant={hasManual ? "outline" : "default"}>
          {hasManual ? "添加评价方案" : "人工确认方案"}
        </Button>
      </DialogTrigger>
    </div>
    {open && <SchemeForm {...props} onConfirm={scope => { props.onConfirm(scope); setOpen(false); }} />}
  </Dialog>;
}

function SchemeForm({ state, targets, disabled, onConfirm }: SchemeProps) {
  const parts = targets?.pendingParts ?? state.classificationV2?.pendingParts ?? [];
  const outputs = targets?.outputs ?? [];
  const labels = new Set(outputs.map(item => item.label.trim()));
  const [label, setLabel] = useState(() => {
    let number = outputs.length + 1;
    while (labels.has(`方案 ${number}`)) number++;
    return `方案 ${number}`;
  });
  const [description, setDescription] = useState("");
  const [features, setFeatures] = useState<string[]>([]);
  const [partIds, setPartIds] = useState<string[]>(parts.length === 1 ? [parts[0].id] : []);
  const duplicate = labels.has(label.trim());
  const choices = evidenceFeatures(state);
  const solution = state.disclosure?.technicalSolution?.trim();
  const canConfirm = label.trim() && !duplicate && (description.trim() || features.length) && (!parts.length || partIds.length);
  function confirm() {
    if (!canConfirm || disabled) return;
    let id = 1;
    while (outputs.some(output => output.targetId === `manual:${id}`)) id++;
    onConfirm({ targetId: `manual:${id}`, label: label.trim(), description: description.trim(), features, partIds });
  }
  return (
    <DialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-5 sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>人工确认方案</DialogTitle>
        <DialogDescription>{choices.length
          ? "可勾选技术特征或填写方案内容。只有勾选的特征会带入本方案的比对证据。"
          : "填写本次要评价的技术方案，确认后即可选择文献类型。"}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-1 py-1 text-sm">
        <div className="space-y-2">
          <label htmlFor="review-scheme-name" className="font-medium">方案名称</label>
          <Input id="review-scheme-name" value={label} maxLength={100} onChange={event => setLabel(event.target.value)} />
          {duplicate && <p className="text-destructive" role="alert">已有同名方案，请更换名称。</p>}
        </div>
        {!!parts.length && <fieldset className="space-y-2">
          <legend className="font-medium">本次确认的待核对项</legend>
          {parts.map(part => <label key={part.id} className="flex cursor-pointer items-start gap-2 leading-6">
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={partIds.includes(part.id)}
              onChange={event => setPartIds(event.target.checked ? [...partIds, part.id] : partIds.filter(id => id !== part.id))} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {formatClassificationExplanation(part.reason)}
              {!!part.featureIds.length && <span className="block text-xs leading-5 text-muted-foreground">
                {part.featureIds.map(id => state.retrievalPlan?.targetStructure?.features.find(feature => feature.id === id)?.text || id).join("；")}
              </span>}
            </span>
          </label>)}
        </fieldset>}
        {!!choices.length && <fieldset className="min-w-0">
          <legend className="mb-2 font-medium">已比对特征（已选 {features.length} 项）</legend>
          <div className="divide-y rounded-lg border">
            {choices.map(text => <label key={text} className="flex cursor-pointer items-start gap-3 px-3 py-2.5 leading-6 hover:bg-muted/40">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={features.includes(text)}
                onChange={event => setFeatures(event.target.checked ? [...features, text] : features.filter(item => item !== text))} />
              <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</span>
            </label>)}
          </div>
        </fieldset>}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label htmlFor="review-scheme-text" className="font-medium">方案内容</label>
            {!description && solution && solution.length <= 2000 &&
              <Button type="button" variant="link" size="sm" onClick={() => setDescription(solution)}>带入待比对方案</Button>}
          </div>
          <Textarea id="review-scheme-text" value={description} maxLength={2000} rows={3}
            placeholder="可填写权利要求、特征组合或技术方案" onChange={event => setDescription(event.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <DialogClose asChild><Button type="button" variant="outline">取消</Button></DialogClose>
        <Button type="button" disabled={disabled || !canConfirm} onClick={confirm}>确认方案</Button>
      </DialogFooter>
    </DialogContent>
  );
}
