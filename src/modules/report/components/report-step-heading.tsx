"use client";

import { createContext, useContext, type ReactNode } from "react";
import { WorkflowSteps, type WorkflowStep } from "@/shared/ui/workflow-steps";
import type { ReportView, WorkspaceDraft } from "../domain/workspace-draft";

export const ReportLoadingContext = createContext<ReactNode>(null);

export function ReportLoading() {
  return useContext(ReportLoadingContext);
}

type Page = WorkspaceDraft[WorkspaceDraft["tool"]]["view"];

const steps: Record<Page, WorkflowStep> = {
  source: { label: "技术方案" },
  editor: { label: "检索式", prerequisite: "请先生成检索式" },
  conditions: { label: "专利检索" },
  results: { label: "专利检索结果", prerequisite: "请先检索专利" },
  materials: { label: "报告材料", shortLabel: "材料" },
  review: { label: "复核文献比对", shortLabel: "复核", prerequisite: "请先提交报告材料进行比对" },
  evaluation: { label: "确认提案评估", shortLabel: "评估", prerequisite: "请先确认文献比对" },
  preview: { label: "报告预览", shortLabel: "预览", prerequisite: "请先生成报告预览" },
};

export function ReportPageHeader({ view, children }: {
  view: ReportView;
  children: ReactNode;
}) {
  return (
    <header className="@container/step-title space-y-2">
      <h2 id={`report-${view}-label`} className="text-2xl font-semibold tracking-tight sm:text-3xl @max-[15rem]/step-title:text-xl">
        {steps[view].label}
      </h2>
      <p className="text-sm leading-6 text-muted-foreground">{children}</p>
      <ReportLoading />
    </header>
  );
}

// 查看已解锁的步骤只切换本地视图，不提交表单或推进后台任务。
export function ReportStepNavigation<T extends Page>({ pages, current, latest, disabled, onChange }: {
  pages: readonly T[];
  current: T;
  latest: T;
  disabled: boolean;
  onChange: (view: T) => void;
}) {
  return (
    <WorkflowSteps
      label="当前功能步骤"
      steps={pages.map(page => steps[page])}
      current={pages.indexOf(current)}
      lastAvailable={pages.indexOf(latest)}
      disabled={disabled}
      onChange={index => {
        if (pages[index] !== current) onChange(pages[index]);
      }}
    />
  );
}
