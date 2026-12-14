"use client";

import { Check } from "lucide-react";
import { cn } from "@/shared/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export type WorkflowStep = {
  label: string;
  shortLabel?: string;
  prerequisite?: string;
};

export function WorkflowSteps({
  label,
  steps,
  current,
  lastAvailable,
  disabled,
  onChange,
  className,
}: {
  label: string;
  steps: readonly WorkflowStep[];
  current: number;
  lastAvailable: number;
  disabled: boolean;
  onChange: (index: number) => void;
  className?: string;
}) {
  const multi = steps.length > 2;
  return (
    <nav aria-label={label} className={cn("@container/steps shrink-0", className)}>
      <ol className={cn(
        "mx-auto flex max-w-full items-center justify-center",
        multi
          ? "w-full @max-[46rem]/steps:max-w-xl @min-[46rem]/steps:w-fit @min-[46rem]/steps:gap-4"
          : "w-fit gap-1 @min-[20rem]/steps:gap-4",
      )}>
        {steps.map(({ label, shortLabel, prerequisite }, index) => {
          const selected = index === current;
          const blocked = disabled || index > lastAvailable;
          const hint = !disabled && index > lastAvailable ? prerequisite : undefined;
          const button = (
            <button
              type="button"
              aria-label={label}
              aria-current={selected ? "step" : undefined}
              aria-disabled={blocked}
              aria-description={hint}
              disabled={blocked && !hint}
              onClick={() => { if (!blocked) onChange(index); }}
              className={cn(
                "flex min-h-11 min-w-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-1 text-xs text-muted-foreground",
                multi
                  ? "@max-[46rem]/steps:flex-col @max-[46rem]/steps:gap-1 @max-[46rem]/steps:py-1 @min-[26rem]/steps:text-sm @min-[46rem]/steps:px-2"
                  : "@min-[20rem]/steps:px-2 @min-[20rem]/steps:text-sm",
                selected ? "font-semibold text-primary" : !blocked && "cursor-pointer hover:bg-accent hover:text-primary",
                blocked && !selected && "cursor-not-allowed",
              )}
            >
              <span aria-hidden="true" className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full text-xs",
                selected ? "bg-primary text-primary-foreground" : "border bg-card",
              )}>
                {!selected && index < lastAvailable ? <Check className="size-3.5" /> : index + 1}
              </span>
              {shortLabel ? (
                <>
                  <span className="@max-[26rem]/steps:hidden">{label}</span>
                  <span className="@min-[26rem]/steps:hidden">{shortLabel}</span>
                </>
              ) : label}
            </button>
          );
          return (
            <li key={label} className={cn(
              "relative flex items-center justify-center gap-[inherit]",
              multi && "@max-[46rem]/steps:flex-1",
            )}>
              {index > 0 && (
                <span aria-hidden="true" className={cn(
                  "pointer-events-none h-px bg-border",
                  multi
                    ? "@max-[46rem]/steps:absolute @max-[46rem]/steps:top-4 @max-[46rem]/steps:left-[calc(-50%+1.125rem)] @max-[46rem]/steps:w-[calc(100%-2.25rem)] @min-[46rem]/steps:w-5"
                    : "w-3 @min-[20rem]/steps:w-5",
                )} />
              )}
              {hint ? (
                <Tooltip delayDuration={300}>
                  <TooltipTrigger asChild>{button}</TooltipTrigger>
                  <TooltipContent sideOffset={6}>{hint}</TooltipContent>
                </Tooltip>
              ) : button}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
