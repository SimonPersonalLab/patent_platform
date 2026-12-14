"use client";

import { Textarea } from "@/shared/ui/textarea";
import { useId } from "react";

export function DisclosureInputMethod({ mode, text, onModeChange, onTextChange, disabled = false }: {
  mode: "file" | "text"; text: string; onModeChange: (mode: "file" | "text") => void;
  onTextChange: (text: string) => void; disabled?: boolean;
}) {
  const groupName = useId();
  return <div className="space-y-3">
    <fieldset disabled={disabled} className="flex flex-wrap gap-4 text-sm">
      <legend className="mb-2 font-medium">材料提供方式</legend>
      <label className="flex items-center gap-2"><input type="radio" name={groupName} checked={mode === "file"} onChange={() => onModeChange("file")} />上传文件</label>
      <label className="flex items-center gap-2"><input type="radio" name={groupName} checked={mode === "text"} onChange={() => onModeChange("text")} />输入文本</label>
    </fieldset>
    {mode === "text" && <label className="block space-y-2 text-sm">
      <span className="font-medium">技术方案文本</span>
      <Textarea value={text} onChange={event => onTextChange(event.target.value)} disabled={disabled} maxLength={120000} rows={10}
        placeholder="输入或粘贴技术方案，描述技术对象、结构或实现步骤、连接关系及必要条件。无需整理成完整交底书。" />
      <span className="block text-xs text-muted-foreground">至少 20 字，最多 12 万字；请提供具体技术内容。已输入 {text.trim().length} 字。</span>
    </label>}
  </div>;
}
