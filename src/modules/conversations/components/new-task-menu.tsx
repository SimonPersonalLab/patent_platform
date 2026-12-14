"use client";

import {
  ChevronDown, ClipboardPenLine, FileBarChart, FileScan, FileSearch,
  MessageSquare, Plus, Search,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

const tasks = [
  { id: "qa", label: "通用问答", icon: MessageSquare },
  { id: "analysis", label: "专利解析", icon: FileScan },
  { id: "disclosure", label: "专利交底书", icon: ClipboardPenLine },
] as const;

const reportTasks = [
  { id: "formula", label: "生成检索式", icon: FileSearch },
  { id: "search", label: "专利检索", icon: Search },
  { id: "report", label: "生成检索报告", icon: FileBarChart },
] as const;

type Task = (typeof tasks)[number] | (typeof reportTasks)[number];
export type NewTaskKind = Task["id"];

export function NewTaskMenu({ compact = false, disabled, onChoose }: {
  compact?: boolean;
  disabled: boolean;
  onChoose: (task: NewTaskKind) => void;
}) {
  const item = ({ id, label, icon: Icon }: Task) => (
    <DropdownMenuItem key={id} disabled={disabled} onSelect={() => onChoose(id)}
      className="min-h-10 cursor-pointer gap-3 px-3">
      <Icon aria-hidden="true" />
      {label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant={compact ? "ghost" : "outline"}
          size={compact ? "icon" : "default"} disabled={disabled}
          aria-label="新建任务" title={compact ? "新建任务" : undefined}
          className={compact ? "mt-3" : "group min-h-10 w-full justify-start gap-2 border-primary/25 bg-card text-primary shadow-none data-[state=open]:bg-accent"}>
          <Plus aria-hidden="true" />
          {!compact && <>新建任务<ChevronDown aria-hidden="true" className="ml-auto transition-transform group-data-[state=open]:rotate-180" /></>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="选择任务类型" align="start"
        side={compact ? "right" : "bottom"} sideOffset={6} collisionPadding={8}
        className={compact ? "w-52" : "w-[var(--radix-dropdown-menu-trigger-width)]"}>
        <DropdownMenuGroup>{tasks.map(item)}</DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup aria-label="专利检索与报告">{reportTasks.map(item)}</DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
