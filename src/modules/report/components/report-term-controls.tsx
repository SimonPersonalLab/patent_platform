"use client";

import { useId, useState } from "react";
import { Pencil } from "lucide-react";
import { cn } from "@/shared/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

export function AddTermPopover({ kind, displayId, disabled, onAdd, hint, editValue }: {
  editValue?: string;
  kind: "keyword" | "ipc";
  displayId: string;
  disabled: boolean;
  onAdd: (input: string) => void;
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const id = useId();
  const ipc = kind === "ipc";
  const label = editValue ? (ipc ? "修改 IPC" : "修改关键词") : ipc ? "添加 IPC" : "添加关键词";
  const changeOpen = (next: boolean) => {
    setOpen(next);
    setValue(open && editValue || "");
    setError("");
  };
  const confirm = () => {
    if (disabled || !value.trim()) return;
    try {
      onAdd(value);
      changeOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `无法${label}`);
    }
  };
  return (
    <Popover open={open && !disabled} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size={editValue ? "icon" : "sm"} variant="ghost" disabled={disabled}
          aria-label={editValue ? label + " " + editValue : undefined}
          className={editValue ? "size-7 shrink-0 text-muted-foreground hover:text-primary" : "text-primary"}>
          {editValue ? <Pencil className="size-3.5" aria-hidden /> : label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} collisionPadding={12} aria-labelledby={id}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-1.5rem))] space-y-3 overflow-y-auto rounded-xl">
        <h4 id={id} className="text-sm font-semibold">{label}<span className="ml-2 text-xs font-normal text-muted-foreground">{displayId}</span></h4>
        <Input aria-label={`${displayId} ${ipc ? "新 IPC 分类号" : "新关键词"}`}
          value={value} maxLength={ipc ? 400 : 2000} autoComplete="off"
          placeholder={ipc ? "如 H01M10/613，多个用逗号分隔" : "输入关键词，多个词用逗号分隔"}
          aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined}
          onChange={event => { setValue(event.target.value); setError(""); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              confirm();
            }
          }} />
        {error ? <p id={`${id}-note`} role="alert" className="text-sm text-destructive">{error}</p>
          : hint && <p id={`${id}-note`} className="text-xs leading-5 text-muted-foreground">{hint}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => changeOpen(false)}>取消</Button>
          <Button type="button" size="sm" disabled={disabled || !value.trim()} onClick={confirm}>{editValue ? "确认修改" : "确认添加"}</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function RemovalChoice({ value, ipc = false, selected, disabled, onToggle }: {
  value: string;
  ipc?: boolean;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" aria-pressed={selected} aria-label={`${ipc ? "IPC 分类号" : "关键词"} ${value}`}
      onClick={onToggle} disabled={disabled}
      className={cn(
        "min-h-8 min-w-0 max-w-full rounded-md ring-1 ring-inset [overflow-wrap:anywhere]",
        "transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50",
        // 与浏览时的标签等宽，切换到多选时保持每一行的项目位置。
        ipc ? "border border-transparent px-2 py-1 font-mono text-xs" : "px-5 py-1.5 font-medium",
        selected
          ? "bg-destructive/5 text-destructive line-through decoration-destructive/50 ring-destructive/30"
          : "bg-card text-foreground ring-border hover:bg-accent hover:ring-primary/40",
      )}>
      {value}
    </button>
  );
}
