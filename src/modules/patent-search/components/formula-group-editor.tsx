"use client";

import { useRef, useState, type ReactElement } from "react";
import { ChevronDown, Ellipsis, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import { AlertMessage } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { validateWorkbenchFormula } from "../domain/formula";
import {
  appendCondition, appendGroup, changeRelation, changeRelations, keywordLiteral, removeCondition, replaceSpan,
  type FormulaTerm, type readFormulaGroups,
} from "../domain/formula-groups";
import type { FormulaOperator, FormulaOperatorValue } from "../domain/formula-operators";

const relations = {
  AND: ["且", "同时满足"], OR: ["或", "满足任一"],
  "AND NOT": ["排除", "排除后项"], "OR NOT": ["或非", "或不含后项"],
} as const;
type Groups = ReturnType<typeof readFormulaGroups>;
type Commit = (next: string) => void;

function RelationChoices({ op, change }: { op: FormulaOperator; change: (value: FormulaOperatorValue) => void }) {
  return <DropdownMenuRadioGroup value={op.value} onValueChange={v => change(v as FormulaOperatorValue)}>
    {(Object.keys(relations) as FormulaOperatorValue[]).map(value => (
      <DropdownMenuRadioItem key={value} value={value} className="min-h-9 gap-5">
        {relations[value][1]} <span className="ml-auto font-mono text-xs text-muted-foreground">{value}</span>
      </DropdownMenuRadioItem>
    ))}
  </DropdownMenuRadioGroup>;
}

function RelationButton({ op, label, disabled, change }: {
  op: FormulaOperator; label: string; disabled: boolean; change: (value: FormulaOperatorValue) => void;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" disabled={disabled} aria-label={`${label}，${op.value}`} title={`${relations[op.value][1]} (${op.value})`}
        className="inline-flex min-h-8 items-center gap-0.5 rounded-md px-1 text-sm font-medium text-primary hover:bg-accent data-[state=open]:bg-accent">
        {relations[op.value][0]}<ChevronDown className="size-3" aria-hidden />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent collisionPadding={12}><RelationChoices op={op} change={change} /></DropdownMenuContent>
  </DropdownMenu>;
}

function TermEditor({ children, label, term, initialRelation = "AND", onSave, onRemove }: {
  children: ReactElement; label: string; term?: FormulaTerm; initialRelation?: "AND" | "OR";
  onSave: (value: string, relation: "AND" | "OR") => void; onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [relation, setRelation] = useState(initialRelation);
  const [error, setError] = useState("");
  const save = () => {
    try { onSave(value, relation); setOpen(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "请核对检索词"); }
  };
  return <Popover open={open} onOpenChange={next => {
    setOpen(next);
    if (next) { setValue(term?.text || ""); setRelation(initialRelation); setError(""); }
  }}>
    <PopoverTrigger asChild>{children}</PopoverTrigger>
    <PopoverContent aria-label={label} collisionPadding={12} className="w-[min(21rem,calc(100vw-2rem))] gap-3 rounded-xl">
      <label className="space-y-2">
        <span className="text-sm font-medium">{label}</span>
        <Input value={value} onFocus={event => event.target.select()} placeholder="输入检索词"
          onChange={event => { setValue(event.target.value); setError(""); }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); save(); }
          }} />
      </label>
      {!term && <div role="group" aria-label="连接方式" className="flex gap-1">
        {(["AND", "OR"] as const).map(item => <Button key={item} type="button" size="sm" variant={relation === item ? "secondary" : "ghost"}
          aria-pressed={relation === item} onClick={() => setRelation(item)}>{relations[item][1]} {item}</Button>)}
      </div>}
      {error && <AlertMessage tone="error" className="p-2">{error}</AlertMessage>}
      <div className="flex items-center justify-end gap-1">
        {onRemove && <Button type="button" variant="ghost" size="sm" className="mr-auto text-destructive" onClick={() => { setOpen(false); onRemove(); }}>移除</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>取消</Button>
        <Button type="button" size="sm" disabled={!value.trim()} onClick={save}>{term ? "保存" : "添加"}</Button>
      </div>
    </PopoverContent>
  </Popover>;
}

export function FormulaGroupEditor({ formula, groups, onChange, disabled, visible }: {
  formula: string; groups: Groups; onChange: Commit; disabled: boolean; visible: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [history, setHistory] = useState<{ current: string; past: string[]; future: string[] }>({ current: formula, past: [], future: [] });
  const [error, setError] = useState("");
  // 仅切换视图时保留撤销记录。用户直接改写原文时开始新的编辑记录。
  if (history.current !== formula) {
    setHistory({ current: formula, past: [], future: [] });
    setError("");
  }
  if (!visible) return null;
  const { rows, joins } = groups;
  const uniform = (["AND", "OR"] as const).find(value => joins.length && joins.every(op => op.value.startsWith(value)));
  const mixed = !!joins.length && (!uniform || joins.some(op => op.value.endsWith(" NOT")));
  const commit = (next: string) => {
    validateWorkbenchFormula(next);
    if (next !== formula) {
      setHistory({ current: next, past: [...history.past.slice(-49), formula], future: [] });
      onChange(next);
    }
    setError("");
  };
  const apply = (next: string) => {
    try { commit(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "请核对检索条件"); }
  };
  const change = (op: FormulaOperator) => (value: FormulaOperatorValue) => apply(changeRelation(formula, op, value));
  const undo = () => {
    if (!history.past.length) return;
    onChange(history.past[history.past.length - 1]);
    setHistory({ current: history.past[history.past.length - 1], past: history.past.slice(0, -1), future: [formula, ...history.future] });
    setError("");
  };
  const redo = () => {
    if (!history.future.length) return;
    onChange(history.future[0]);
    setHistory({ current: history.future[0], past: [...history.past, formula], future: history.future.slice(1) });
    setError("");
  };

  return <div role="group" aria-label="调整逻辑关系" className="min-w-0 text-sm" onKeyDown={event => {
    if (disabled || !(event.target instanceof HTMLButtonElement) || !event.currentTarget.contains(event.target)) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
    }
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className={joins.length ? "font-medium @max-sm/search-workbench:sr-only" : "font-medium"}>{rows.length} 组条件</span>
        {joins.length > 0 && <div role="group" aria-label="组间关系" className="inline-flex gap-1 rounded-lg bg-muted p-1">
          {(["OR", "AND"] as const).map(value => (
            <button key={value} type="button" disabled={disabled} aria-pressed={uniform === value}
              onClick={() => apply(changeRelations(formula, joins, value))}
              className="min-h-8 rounded-md px-2 text-xs text-muted-foreground hover:text-primary aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-primary sm:px-3 sm:text-sm">
              {value === "OR" ? "任一组" : "全部组"} <span className="font-mono text-xs @max-[18rem]/search-workbench:hidden">{value}</span>
            </button>
          ))}
        </div>}
      </div>
      <div className="ml-auto flex gap-1">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="撤销" title="撤销" disabled={disabled || !history.past.length} onClick={undo}><Undo2 /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="重做" title="重做" disabled={disabled || !history.future.length} onClick={redo}><Redo2 /></Button>
      </div>
    </div>
    {error && <AlertMessage tone="error" className="mt-2">{error}</AlertMessage>}
    <ol ref={list} className="max-h-[clamp(12rem,calc(100dvh-35.5rem),24rem)] @md/search-workbench:max-h-[clamp(14rem,calc(100dvh-31rem),34rem)] divide-y overflow-y-auto px-1 -mx-1" aria-label="检索条件组">
      {rows.map((row, index) => {
        const name = `第 ${index + 1} 组`;
        const previous = joins[index - 1];
        const joinLabel = `${name}与上一组的关系`;
        return <li key={index} className="flex min-w-0 items-start gap-1 py-3 sm:gap-3" aria-label={name}>
          <span aria-hidden="true" className="hidden min-h-8 min-w-6 items-center font-mono text-xs text-muted-foreground @md/search-workbench:flex">
            {String(index + 1).padStart(2, "0")}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-2 sm:gap-x-1.5">
            {mixed && previous && <RelationButton op={previous} label={joinLabel} disabled={disabled} change={change(previous)} />}
            {row.terms.map((term, i) => {
              const op = row.operators[i - 1];
              const before = formula.slice(op?.end ?? row.content.start, term.start).trim();
              const after = formula.slice(term.end, row.operators[i]?.start ?? row.content.end).trim();
              return <span key={i} className="inline-flex min-w-0 max-w-full items-center gap-1 sm:gap-1.5">
                {op && <RelationButton op={op} label={`${name}第 ${i} 处逻辑关系`} disabled={disabled} change={change(op)} />}
                <span className="inline-flex min-w-0 items-center gap-0.5">
                  {before && <span className="break-all font-mono text-muted-foreground">{before}</span>}
                  <TermEditor label="修改检索词" term={term}
                    onSave={value => commit(replaceSpan(formula, term, keywordLiteral(value, term)))}
                    onRemove={term.removal ? () => apply(removeCondition(formula, term.removal!)) : undefined}>
                    <button type="button" disabled={disabled} title="点击修改检索词"
                      className="min-h-8 min-w-0 rounded-md bg-accent px-2.5 py-1 text-left leading-5 text-accent-foreground hover:bg-primary/15 hover:text-primary data-[state=open]:ring-1 data-[state=open]:ring-primary [overflow-wrap:anywhere]">
                      {term.text}
                    </button>
                  </TermEditor>
                  {after && <span className="break-all font-mono text-muted-foreground">{after}</span>}
                </span>
              </span>;
            })}
            <TermEditor label="添加检索词" onSave={(value, relation) => commit(appendCondition(formula, row, value, relation))}>
              <Button type="button" size="icon-sm" variant="ghost" className="text-primary" disabled={disabled} title="添加检索词" aria-label={`${name}添加检索词`}><Plus /></Button>
            </TermEditor>
          </div>
          {(previous || row.direct.length || row.removal) ? <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" disabled={disabled} aria-label={`${name}更多操作`}><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" collisionPadding={12}>
              {row.direct.length > 0 && <>
                <DropdownMenuLabel>组内关系</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => apply(changeRelations(formula, row.direct, "AND"))}>全部满足 AND</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => apply(changeRelations(formula, row.direct, "OR"))}>满足任一 OR</DropdownMenuItem>
              </>}
              {previous && <>
                {row.direct.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel>与上一组的关系</DropdownMenuLabel>
                <RelationChoices op={previous} change={change(previous)} />
              </>}
              {row.removal && <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => apply(removeCondition(formula, row.removal!))}><Trash2 />移除本组</DropdownMenuItem>
              </>}
            </DropdownMenuContent>
          </DropdownMenu> : null}
        </li>;
      })}
    </ol>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t py-2">
      <TermEditor label="添加条件组" initialRelation={uniform === "AND" ? "AND" : "OR"}
        onSave={(value, relation) => {
          commit(appendGroup(formula, groups, value, relation));
          requestAnimationFrame(() => list.current?.lastElementChild?.scrollIntoView({ block: "nearest" }));
        }}>
        <Button type="button" size="sm" className="text-primary" variant="ghost" disabled={disabled}><Plus />添加条件组</Button>
      </TermEditor>
      <span className="text-xs text-muted-foreground @max-sm/search-workbench:hidden">点击检索词或连接词即可修改</span>
      <span className="ml-auto text-xs text-muted-foreground @sm/search-workbench:hidden">共 {rows.length} 组</span>
    </div>
  </div>;
}
