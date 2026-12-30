"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/shared/ui/hover-card";
import type { ReviewedClassification } from "../contracts/classification";
import { formatClassificationExplanation } from "../domain/classification-display";
import { formatFeatureReferences } from "../domain/feature-tree";
import type { RetrievalPlan } from "@/modules/patent-search/contracts/retrieval";
import { describeStructuredClassificationReview, legacyStructureReviewReason } from "../domain/structure-classification-policy";

const reviewIssueLabels: Record<string, string> = {
  "A候选尚未完成本次范围内的X/Y路径分析或存在关键未决项":
    "历史结果仅保存了X/Y分析或关键未决项的合并提示；请重新分析文献以查看具体触发情况。",
  "模型未确认该文献具有实质技术关联，不能直接确认A":
    "A 类技术关联待核对。请结合文献原文，确认相同点是否涉及目标方案的具体技术问题、手段或作用机制。",
};

type ValidationProps = {
  result: Pick<ReviewedClassification, "category" | "candidateCategory" | "judgmentPath" | "ruleValidation" | "manualReview"> & Partial<Pick<ReviewedClassification, "conclusion" | "reviewNote" | "riskFlags" | "decisionAudit">>;
  displayIds?: Map<string, string>;
  plan?: RetrievalPlan;
};

function renderExplanation({ result, displayIds, plan }: ValidationProps, inCard = false) {
  const audit = result.ruleValidation;
  const reason = result.conclusion || result.reviewNote;
  const legacyReasons = reason === legacyStructureReviewReason ? describeStructuredClassificationReview(plan) : [];
  const displayReason = (text: string) => {
    const localized = formatClassificationExplanation(text);
    return displayIds ? formatFeatureReferences(localized, displayIds) : localized;
  };
  if (!audit && result.riskFlags?.includes("SCHEME_SCOPE_UNRESOLVED"))
    return reason ? <p>{displayReason(reason)}</p> : null;
  if (!audit) return result.category === "REVIEW_REQUIRED" && result.riskFlags?.includes("CLASSIFICATION_INCOMPLETE")
    ? <div className="whitespace-pre-line">
      <p>分析未完成：{legacyReasons.length ? "历史结果未保存具体触发项，当前报告的方案结构显示：" : reason ? displayReason(reason) : "未取得有效分析结果，请重新分析该文献。"}</p>
      {legacyReasons.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4">{legacyReasons.map((item, index) => <li key={index}>{displayReason(item)}</li>)}</ul>}
    </div> : null;
  const verificationReason = result.decisionAudit?.verificationReason;
  const reviewExplanation = verificationReason && <p className="min-w-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere]">模型复核理由：{displayReason(verificationReason)}</p>;
  if (audit.status === "PASS" && result.category !== "REVIEW_REQUIRED") return reviewExplanation;
  const errors = audit.errors.map(error => reviewIssueLabels[error] ?? error);
  const Checks = inCard ? "div" : "details";
  const Heading = inCard ? "p" : "summary";
  return <>
    {result.candidateCategory && result.candidateCategory !== "REVIEW_REQUIRED" && <p>模型候选：{formatClassificationExplanation(result.candidateCategory)}{result.judgmentPath === "X_INVENTIVENESS" ? "（单篇创造性）" : result.judgmentPath === "X_NOVELTY" ? "（新颖性）" : ""}</p>}
    {audit.status === "PASS" ? <p>{result.reviewNote?.includes("智能体 C 未同意该分类")
      ? "程序条件已通过，但模型复核未同意候选结论，请人工核对。"
      : result.reviewNote?.includes("智能体 C 未返回有效复核结果")
        ? "程序条件已通过，但未取得有效的模型复核结果，请重新分析或人工核对。"
        : "程序条件已通过，模型复核尚未确认，请核对候选结论。"}</p> : <Checks>
      <Heading className={inCard ? "font-medium" : "cursor-pointer"}>待核对事项（{errors.length}）</Heading>
      <ul className="mt-1 list-disc space-y-1 pl-4 marker:text-primary">{errors.map((error, index) => <li key={index}>{displayReason(error)}</li>)}</ul>
    </Checks>}
    {reviewExplanation}
  </>;
}

export function ReportClassificationValidation(props: ValidationProps) {
  const explanation = renderExplanation(props);
  return explanation && <div className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{explanation}</div>;
}

export function ClassificationTypeLabel({ title, disabled, scopeConfirmed, ...props }: ValidationProps & { title: string; disabled?: boolean; scopeConfirmed?: boolean }) {
  const manual = props.result.manualReview;
  const explanation = renderExplanation(manual
    ? { ...props, result: { ...props.result, category: manual.originalCategory } } : props, true);
  return explanation
    ? <ClassificationHelp title={title} disabled={disabled}>
        {manual ? <p className="font-medium">原始判断依据，报告采用人工选择的类型。</p>
          : scopeConfirmed && <p className="font-medium">方案已确认，请选择类型。以下为原始判断依据。</p>}
        {explanation}
      </ClassificationHelp>
    : <span className="mb-1 block text-xs text-muted-foreground">修改类型</span>;
}

function ClassificationHelp({ title, disabled, children }: { title: string; disabled?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  return (
    <HoverCard open={open && !disabled} onOpenChange={setOpen} openDelay={200} closeDelay={180}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`修改类型，查看《${title}》的分类说明`}
          aria-describedby={open && !disabled ? id : undefined}
          onClick={() => setOpen(true)}
          onPointerUp={event => { if (event.pointerType === "touch") setOpen(true); }}
          onKeyDown={event => {
            const card = content.current;
            if (!card || card.scrollHeight <= card.clientHeight) return;
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              card.scrollBy(0, event.key === "ArrowUp" ? -48 : 48);
            }
          }}
          className="-mt-1 mb-1 flex min-h-6 cursor-help items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default data-[state=open]:text-primary pointer-coarse:min-h-9"
        >
          修改类型 <Info className="size-3.5" aria-hidden="true" />
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        ref={content}
        id={id}
        role="tooltip"
        side={mobile ? "top" : "left"}
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="max-h-[min(65dvh,var(--radix-hover-card-content-available-height))] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl p-0 text-left text-sm whitespace-normal shadow-lg [overflow-wrap:anywhere]"
      >
        <p className="sticky top-0 border-b bg-popover px-4 py-2.5 font-semibold text-primary">分类说明</p>
        <div className="space-y-2 px-4 py-3 leading-6">{children}</div>
      </HoverCardContent>
    </HoverCard>
  );
}
