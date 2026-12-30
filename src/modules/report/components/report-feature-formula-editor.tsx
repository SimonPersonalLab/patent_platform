"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { Fragment, useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { getFormulaOperators } from "@/modules/patent-search/domain/formula-operators";
import { readReportFormula } from "../domain/report-keyword-formula";

export function ReportFeatureFormulaEditor({
  formula,
  keywordLimit,
  toolbar,
  preview,
  label,
  disabled,
  onStart,
  onSave,
  onCancel,
}: {
  formula: string;
  keywordLimit?: number;
  toolbar?: React.ReactNode;
  preview?: React.ReactNode;
  label: string;
  disabled?: boolean;
  onStart: () => void;
  onSave: (formula: string) => void;
  onCancel: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(formula);
  const [keyword, setKeyword] = useState("");
  const [connector, setConnector] = useState("AND");
  const [error, setError] = useState("");
  const text = useRef<HTMLTextAreaElement>(null);
  const selection = useRef({ start: formula.length, end: formula.length });
  useEffect(() => {
    if (!editing) setDraft(formula);
  }, [formula, editing]);
  const change = (value: string) => {
    setDraft(value);
    setError("");
  };
  const insert = (value: string, group = false, term = false) => {
    const { start, end } = selection.current;
    const before = draft.slice(0, start),
      after = draft.slice(end);
    let added = value;
    if (group) added = `(${draft.slice(start, end)})`;
    if (term) {
      const left = before.trimEnd(),
        right = after.trimStart();
      const prefix = left && !/(?:\(|\bAND|\bOR|\bNOT)$/.test(left) ? ` ${connector} `
        : connector === "AND NOT" && !/\bNOT$/.test(left) ? " NOT " : " ";
      const suffix = right && !/^(?:\)|AND\b|OR\b)/.test(right) ? ` ${connector === "AND NOT" ? "AND" : connector} ` : " ";
      added = `${prefix}${value}${suffix}`;
    }
    change(before + added + after);
    const cursor = start + added.length - (group && start === end ? 1 : 0);
    selection.current = { start: cursor, end: cursor };
    requestAnimationFrame(() => {
      text.current?.focus();
      text.current?.setSelectionRange(cursor, cursor);
    });
  };
  const operators = getFormulaOperators(draft);
  return (
    <div
      className={toolbar
        ? `flex flex-col gap-2 border-t pt-2 ${editing ? "" : "min-[500px]:[@media(max-height:540px)]:flex-row min-[500px]:[@media(max-height:540px)]:items-center min-[500px]:[@media(max-height:540px)]:gap-1"}`
        : "space-y-3 rounded-xl border bg-background p-3 sm:p-4"}
      aria-label={`${label} 检索式编辑器`}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 [@media(max-height:360px)]:!gap-0.5 sm:gap-2 max-sm:[&_button]:px-2 max-sm:[&_button]:text-xs min-[500px]:[@media(max-height:540px)]:max-w-40">
        {toolbar || <span className="text-sm font-medium">检索式</span>}
        {!editing ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setDraft(formula);
                setError("");
                selection.current = {
                  start: formula.length,
                  end: formula.length,
                };
                setEditing(true);
                onStart();
              }}
            >
              修改
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                onCancel();
                setEditing(false);
                setError("");
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => {
                try {
                  readReportFormula(draft, keywordLimit, true);
                  onSave(draft);
                  setEditing(false);
                  setError("");
                } catch (cause) {
                  setError(
                    cause instanceof Error ? cause.message : "检索式语法不正确",
                  );
                }
              }}
            >
              保存
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <>
          <p className="text-xs text-muted-foreground">
            选中文字后点击“括号”分组。
          </p>
          {!!operators.length && (
            <div
              aria-label={`${label} 逻辑关系`}
              className="max-h-[30dvh] overflow-y-auto rounded-lg bg-muted/40 p-3 text-sm leading-loose [overflow-wrap:anywhere]"
            >
              {operators.map((operator, index) => (
                <Fragment key={index}>
                  <span className="whitespace-pre-wrap">
                    {draft.slice(
                      index ? operators[index - 1].end : 0,
                      operator.start,
                    )}
                  </span>
                  <select
                    aria-label={`${label} 第${index + 1}处逻辑关系`}
                    value={operator.value}
                    disabled={disabled}
                    className="mx-1 min-h-9 rounded-md border bg-background px-2 font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onChange={(event) =>
                      change(
                        draft.slice(0, operator.start).trimEnd() +
                          ` ${event.target.value} ` +
                          draft.slice(operator.end).trimStart(),
                      )
                    }
                  >
                    {["AND", "OR", "AND NOT", ...(operator.value === "OR NOT" ? ["OR NOT"] : [])].map((value) => (
                      <option key={value} value={value}>
                        {value === "AND NOT" ? "NOT（排除）" : value}
                      </option>
                    ))}
                  </select>
                </Fragment>
              ))}
              <span className="whitespace-pre-wrap">
                {draft.slice(operators.at(-1)!.end)}
              </span>
            </div>
          )}
        </>
      )}
      {!editing && preview ? preview : <Textarea
        ref={text}
        aria-label={`${label} 检索式`}
        aria-invalid={!!error}
        value={editing ? draft : formula}
        readOnly={!editing}
        disabled={disabled}
        maxLength={2000}
        className={`${editing ? "min-h-28 max-h-[36dvh]" : "h-[clamp(3rem,10dvh,6rem)] min-h-0 min-w-0 resize-none field-sizing-fixed"} overflow-y-auto font-mono text-sm leading-relaxed`}
        onChange={(event) => change(event.target.value)}
        onSelect={(event) => {
          selection.current = {
            start: event.currentTarget.selectionStart,
            end: event.currentTarget.selectionEnd,
          };
        }}
      />}
      {editing && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={`${label} 新关键词`}
            placeholder="输入要添加的关键词"
            value={keyword}
            disabled={disabled}
            className="min-w-40 flex-1"
            maxLength={100}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <select
            aria-label={`${label} 添加关键词的逻辑关系`}
            className="min-h-9 rounded-md border bg-background px-2 text-sm"
            value={connector}
            disabled={disabled}
            onChange={(event) => setConnector(event.target.value)}
          >
            {["AND", "OR", "AND NOT"].map((value) => (
              <option key={value} value={value}>
                {value === "AND NOT" ? "NOT（排除）" : value}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !keyword.trim()}
            onClick={() => {
              insert(`"${keyword.trim().replace(/"/g, "")}"`, false, true);
              setKeyword("");
            }}
          >
            添加关键词
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => insert("", true)}
          >
            括号 ( )
          </Button>
        </div>
      )}
      {error && (
        <AlertMessage tone="error">{error}</AlertMessage>
      )}
    </div>
  );
}
