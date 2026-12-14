"use client";

import { ArrowUpRight } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { openFormulaInWorkbench } from "../client/formula-handoff";

export function ApplyFormulaButton({
  formula,
  label,
  disabled,
  combined = false,
}: {
  formula: string;
  label?: string;
  disabled?: boolean;
  combined?: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={label ? `将 ${label} 的检索式应用到专利检索` : undefined}
      title="在新标签页核对检索式，确认后再检索"
      disabled={disabled || !formula.trim()}
      onClick={() => {
        try {
          openFormulaInWorkbench(formula);
        } catch (cause) {
          toast.error(cause instanceof Error ? cause.message : "无法打开专利检索");
        }
      }}
    >
      {combined ? "合并全部检索式（OR）并应用" : "应用到专利检索"}
      <ArrowUpRight className="size-4" aria-hidden="true" />
    </Button>
  );
}
