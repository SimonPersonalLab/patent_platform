"use client";

import { FileSearch, Search, FileChartColumn } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { cn } from "@/shared/utils";

const tools = [
  { id: "formula", icon: FileSearch, label: "生成检索式" },
  { id: "search", icon: Search, label: "专利检索" },
  { id: "report", icon: FileChartColumn, label: "生成报告" },
] as const;
export type ReportTool = typeof tools[number]["id"];

export function ReportToolPanel({ value, navigation, scrollRef, children }: {
  value: ReportTool;
  navigation: ReactNode;
  scrollRef: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel" id="report-tool-panel" aria-labelledby={`tool-${value}`} tabIndex={0}
      className="flex min-h-0 flex-1 flex-col focus-visible:outline-offset-[-2px]"
    >
      {navigation && <div className="report-canvas shrink-0 pt-2 sm:pt-3">{navigation}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" ref={scrollRef} data-report-scroll>
        <div className="report-canvas space-y-6 pt-3 pb-6 sm:pt-5 sm:pb-10">
          {children}
        </div>
      </div>
    </div>
  );
}

export function ReportTools({ value, onChange, locked }: {
  value: ReportTool;
  onChange: (tool: ReportTool) => void;
  locked: boolean;
}) {
  return (
    <div role="tablist" aria-label="检索与报告工具" className="flex gap-5 border-b min-[880px]:gap-8"
      onKeyDown={event => {
        if (locked || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = tools.findIndex(tool => tool.id === value);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tools.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + tools.length) % tools.length;
        onChange(tools[next].id);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next].focus();
      }}>
      {tools.map(({ id, label, icon: Icon }) => (
        <button key={id} id={`tool-${id}`} role="tab" aria-controls="report-tool-panel" type="button"
          aria-selected={value === id} tabIndex={value === id ? 0 : -1} disabled={locked && value !== id}
          onClick={() => onChange(id)}
          className={cn("relative -mb-px inline-flex min-h-12 items-center gap-1.5 whitespace-nowrap border-b-[3px] text-sm sm:min-h-[4.25rem] sm:gap-2 sm:text-[15px] font-medium disabled:cursor-wait disabled:opacity-60",
            value === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
          <Icon className="hidden size-[18px] min-[880px]:block" aria-hidden="true" />{label}
        </button>
      ))}
    </div>
  );
}
