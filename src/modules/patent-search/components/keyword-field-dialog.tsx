"use client";

import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import {
  fieldNames, formulaFieldRows, textFieldCodes, updateFormulaScopes,
  type KeywordScope, type TextFieldCode,
} from "../domain/keyword-scopes";

const columns = ["FULL", ...textFieldCodes] as const;
type Column = (typeof columns)[number];
const labels = { FULL: "全文", ...fieldNames };

function selected(fields: TextFieldCode[], code: Column) {
  return code === "FULL" ? !fields.length : fields.includes(code);
}

function toggle(fields: TextFieldCode[], code: Column, enabled: boolean) {
  if (code === "FULL") return [];
  const next = textFieldCodes.filter(field => field === code ? enabled : fields.includes(field));
  return next.length === textFieldCodes.length ? [] : next;
}

export function KeywordFieldTable({ rows: draft, onChange: setDraft, fill, disabled }: {
  rows: KeywordScope[];
  onChange: (rows: KeywordScope[]) => void;
  fill?: boolean;
  disabled?: boolean;
}) {
  const renderRow = (row?: KeywordScope) => {
    const name = row?.keyword ?? "全部关键词";
    return <tr key={row ? "word-" + name : "all"} className={row ? "border-t hover:bg-muted/40" : "border-t bg-accent/50"}>
      <th scope="row" className="py-2.5 pl-2 text-left font-medium [overflow-wrap:anywhere] sm:pl-4">{name}</th>
      {columns.map(code => {
        const count = row ? Number(selected(row.fields, code)) : draft.filter(item => selected(item.fields, code)).length;
        const checked = count === (row ? 1 : draft.length);
        return <td key={code}>
          <label className="flex min-h-11 cursor-pointer items-center justify-center">
            <input type="checkbox" className="size-4 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              aria-label={name + " " + labels[code]} checked={checked} disabled={disabled}
              ref={element => { if (element) element.indeterminate = count > 0 && !checked; }}
              onChange={() => {
                setDraft(draft.map(item => row && item !== row ? item : { ...item, fields: toggle(item.fields, code, !checked) }));
              }} />
          </label>
        </td>;
      })}
    </tr>;
  };
  return (
    <div role="region" aria-label="关键词检索字段" tabIndex={0}
      className={`${fill ? "h-full min-h-0" : "min-h-24"} overflow-y-auto overscroll-contain scroll-pt-12 rounded-lg border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}>
      <table className="w-full table-fixed text-center text-xs sm:text-sm">
        <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
          <tr>
            <th scope="col" className="w-[29%] py-3 pl-2 text-left font-medium sm:w-[34%] sm:pl-4 [@media(max-height:540px)]:py-1.5">关键词</th>
            {columns.map(code => <th key={code} scope="col" className={`font-medium ${code === "CL" ? "w-[20%] sm:w-[16%]" : code === "DESC" ? "max-sm:w-[15%]" : ""}`}>
              {code === "CL" ? <>权利要求<span className="max-sm:sr-only">书</span></> : labels[code]}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {draft.length > 1 && renderRow()}
          {draft.map(row => renderRow(row))}
        </tbody>
      </table>
    </div>
  );
}

export function KeywordFieldDialog({ rows, onApply, disabled, hint, triggerLabel = "检索字段" }: {
  rows: KeywordScope[];
  triggerLabel?: string;
  onApply: (rows: KeywordScope[]) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<KeywordScope[]>([]);
  const [error, setError] = useState("");
  return <Dialog open={open} onOpenChange={value => {
    if (value) { setDraft(rows); setError(""); }
    setOpen(value);
  }}>
    <DialogTrigger asChild>
      <Button type="button" size="sm" variant="ghost" className="text-primary" disabled={disabled || !rows.length}
        title={rows.length ? "为每个关键词选择检索字段" : "请输入有效的关键词或检索式"}>{triggerLabel}</Button>
    </DialogTrigger>
    <DialogContent className="flex max-h-[90dvh] flex-col gap-4 overflow-y-auto p-4 sm:max-w-2xl sm:p-6">
      <DialogHeader className="shrink-0 text-left">
        <DialogTitle>选择检索字段</DialogTitle>
        <DialogDescription>默认查全文。多选时命中任一字段即可。{hint}</DialogDescription>
      </DialogHeader>
      <KeywordFieldTable rows={draft} onChange={rows => { setError(""); setDraft(rows); }} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" className="mr-auto px-1 text-muted-foreground"
          disabled={!draft.some(item => item.fields.length)}
          onClick={() => { setError(""); setDraft(draft.map(item => ({ ...item, fields: [] }))); }}>全部恢复全文</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>取消</Button>
        <Button type="button" size="sm" disabled={disabled} onClick={() => {
          try {
            if (draft.some((item, i) => item.fields.join() !== rows[i]?.fields.join())) onApply(draft);
            setOpen(false);
          } catch (cause) { setError(cause instanceof Error ? cause.message : "无法更新检索字段"); }
        }}>确认</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

export function FormulaFieldDialog({ formula, onChange, disabled, hint }: {
  formula: string; onChange: (value: string) => void; disabled?: boolean; hint?: string;
}) {
  return <KeywordFieldDialog rows={formulaFieldRows(formula)} disabled={disabled} hint={hint}
    onApply={rows => onChange(updateFormulaScopes(formula, rows))} />;
}
