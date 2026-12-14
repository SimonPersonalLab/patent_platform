"use client";

import { AlertMessage } from "@/shared/ui/alert";

const titles = {
  prepare: "正在处理技术方案和检索式…",
  keywords: "正在组合关键词并推荐 IPC 分类号…",
  save: "正在保存检索方案…",
  features: "正在提取技术特征…",
  queries: "正在生成候选检索式…",
};
export type FormulaStage = keyof typeof titles;

export function FormulaProgress({ stage }: { stage: FormulaStage }) {
  return <AlertMessage loading aria-label={titles[stage]} className="mt-3">{titles[stage]}</AlertMessage>;
}
