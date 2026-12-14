"use client";

import { buildConfirmedReportEvaluation, reportEvaluationFactsSchema } from "@/modules/report/domain/evaluation-confirmation";
import type { AuthorizationBasis } from "@/modules/report/domain/authorization-basis";
import { pendingEnforceability, type EnforceabilityAssessment } from "@/modules/report/domain/enforceability-policy";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { cn } from "@/shared/utils";

export type ReportEvaluationDraft = {
  proposalName: string;
  isUsedOnProduct: boolean | null;
  isStandardEssentialPatent: boolean | null;
  manualEnforceability?: "高" | "低" | "无";
  manualEnforceabilitySourceHash?: string;
};

export const initialReportEvaluation: ReportEvaluationDraft = {
  proposalName: "", isUsedOnProduct: null, isStandardEssentialPatent: null,
};

export function ReportEvaluationForm({ value, onChange, disabled = false, authorizationBasis, enforceabilityAssessment }: {
  value: ReportEvaluationDraft;
  onChange: (value: ReportEvaluationDraft) => void;
  disabled?: boolean;
  authorizationBasis?: AuthorizationBasis;
  enforceabilityAssessment?: EnforceabilityAssessment;
}) {
  const ready = reportEvaluationFactsSchema.safeParse(value).success;
  const result = authorizationBasis?.length ? buildConfirmedReportEvaluation({
    proposalName: value.proposalName || "提案",
    isUsedOnProduct: value.isUsedOnProduct ?? false,
    isStandardEssentialPatent: value.isStandardEssentialPatent ?? false,
    manualEnforceability: value.manualEnforceability,
    manualEnforceabilitySourceHash: value.manualEnforceabilitySourceHash,
  }, authorizationBasis, enforceabilityAssessment || pendingEnforceability("pending", "系统将在确认时自动判断维权性。")) : null;
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Label htmlFor="report-proposal-name">提案名称</Label>
        <Input id="report-proposal-name" disabled={disabled} maxLength={300} value={value.proposalName}
          onChange={(event) => onChange({ ...value, proposalName: event.target.value })} />
      </div>
      {([
        { field: "isUsedOnProduct", title: "车型应用（是否用于产品）", options: [{ label: "是", value: true }, { label: "否", value: false }] },
        { field: "isStandardEssentialPatent", title: "是否为标准适配专利", options: [{ label: "是", value: true }, { label: "否", value: false }] },
      ] as const).map(({ field, title, options }) => (
        <fieldset key={field} disabled={disabled} className="space-y-3">
          <legend className="text-sm font-medium">{title}<span className="ms-1 text-muted-foreground">（必选）</span></legend>
          <div className="flex flex-wrap gap-3">
            {options.map((option) => (
              <label key={String(option.value)} className={cn(
                "relative flex min-w-20 flex-1 cursor-pointer items-center justify-center rounded-lg border px-4 py-3 text-sm font-medium focus-within:ring-2 focus-within:ring-primary",
                value[field] === option.value ? "border-primary bg-primary/10 text-primary" : "bg-muted/30 hover:bg-muted/60",
                disabled && "cursor-default opacity-50",
              )}>
                <input className="sr-only" type="radio" name={`report-${field}`} value={String(option.value)}
                  checked={value[field] === option.value} onChange={() => onChange({ ...value, [field]: option.value })} />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <section aria-label="系统维权性判断" className="space-y-2 rounded-lg border bg-muted/20 p-4 text-sm">
        <p className="font-medium">维权性：{enforceabilityAssessment?.value || "待系统判断"}<span className="ms-2 font-normal text-muted-foreground">{enforceabilityAssessment?.status === "ASSESSED" ? "AI 辅助判定" : "系统判定"}</span></p>
        <p className="leading-relaxed text-muted-foreground">{enforceabilityAssessment?.reason || "根据技术方案的车载结构、可感知控制、测试取证及厂内使用等规则自动判断。"}</p>
        {enforceabilityAssessment?.status === "REVIEW_REQUIRED" && <fieldset disabled={disabled} className="space-y-3 pt-2">
          <legend className="font-medium">请选择维权性</legend>
          <div className="flex flex-wrap gap-3">
            {(["高", "低", "无"] as const).map((option) => <label key={option} className={cn(
              "relative flex min-w-20 flex-1 cursor-pointer items-center justify-center rounded-lg border px-4 py-3 font-medium focus-within:ring-2 focus-within:ring-primary",
              value.manualEnforceability === option && value.manualEnforceabilitySourceHash === enforceabilityAssessment.sourceHash ? "border-primary bg-primary/10 text-primary" : "bg-muted/30 hover:bg-muted/60",
              disabled && "cursor-default opacity-50",
            )}>
              <input className="sr-only" type="radio" name="report-manual-enforceability" value={option}
                checked={value.manualEnforceability === option && value.manualEnforceabilitySourceHash === enforceabilityAssessment.sourceHash}
                onChange={() => onChange({ ...value, manualEnforceability: option, manualEnforceabilitySourceHash: enforceabilityAssessment.sourceHash })} />
              {option}
            </label>)}
          </div>
          <p className="text-muted-foreground">高：车载结构或驾驶员可感知的控制方案；低：需要测试取证的控制方案及其他适用方案；无：设计方法、厂内工艺工装等方案。</p>
        </fieldset>}
      </section>
      <section className="space-y-3 rounded-lg border bg-muted/20 p-4" aria-label="自动评估结果" aria-live="polite">
        <h3 className="font-medium">自动评估结果</h3>
        <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-3 lg:grid-cols-5">
          {[
            ["授权前景", result?.authorizationProspect || "分析中"],
            ["用途前景", ready ? result?.usageProspect : "待确认"],
            ["提案等级", ready ? result?.proposalGrade : "待确认"],
            ["申请类型", ready ? result?.applicationType : "待确认"],
            ["审核情况", ready && result ? result.proposalGrade === "不通过" ? "不通过" : result.manualReviewRequired ? "待复核" : "通过" : "待确认"],
          ].map(([title, text]) => <div key={title}><dt className="text-muted-foreground">{title}</dt><dd className="mt-1 font-medium">{text || "待确认"}</dd></div>)}
        </dl>
      </section>
    </div>
  );
}
