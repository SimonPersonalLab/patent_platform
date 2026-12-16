"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useEffect, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import type { SearchStrategy } from "@/modules/patent-search/contracts/agent";
import { formatPublicationNumber } from "@/modules/patents/domain/patent-number";

type Filters = Pick<
  SearchStrategy,
  | "docNumber"
  | "applicant"
  | "dateFrom"
  | "dateTo"
  | "appDateFrom"
  | "appDateTo"
  | "kind"
  | "sortBy"
>;

const kindLabels = {
  I: "发明专利",
  A: "发明公开",
  B: "发明授权",
  U: "实用新型",
  S: "外观设计",
};

export function PatentSearchFilters({
  idPrefix,
  strategy,
  editing,
  disabled = false,
  alwaysEditable = false,
  horizontal = false,
  basicOnly = false,
  compact = false,
  onChange,
}: {
  idPrefix: string;
  strategy: Filters;
  editing: boolean;
  disabled?: boolean;
  alwaysEditable?: boolean;
  horizontal?: boolean;
  basicOnly?: boolean;
  compact?: boolean;
  onChange: (filters: Partial<Filters>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const docNumberHintId = `${idPrefix}-doc-number-hint`;
  // 老报告可精确限定公开、授权或外观设计。只在已有该条件时显示原值。
  const kind = basicOnly && strategy.kind
    ? ({ A: "I", B: "I", S: "", I: "I", U: "U" } as const)[strategy.kind]
    : strategy.kind;
  const controlClass =
    "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

  useEffect(() => {
    if (editing) setExpanded(true);
  }, [editing]);

  return (
    <details
      open={alwaysEditable || expanded}
      onToggle={(event) => {
        if (!alwaysEditable) setExpanded(event.currentTarget.open);
      }}
      className={
        alwaysEditable
          ? "mt-2"
          : "mt-2 rounded-lg border border-border bg-background/60 p-3"
      }
    >
      <summary
        className={`${alwaysEditable ? "hidden" : ""} cursor-pointer rounded text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
      >
        高级条件
        <span className="ms-2 font-normal text-muted-foreground">
          公开号、申请人、申请日、公开日期、专利类型、排序
        </span>
      </summary>
      {editing || alwaysEditable ? (
        <fieldset
          disabled={disabled}
          className={
            compact ? "grid min-w-0 items-start gap-4 text-sm sm:grid-cols-2 [&>fieldset]:col-span-full [&>label]:min-w-0" : horizontal
              ? "mt-4 grid min-w-0 grid-cols-1 items-start gap-4 text-xs @min-[40rem]/search-workbench:grid-cols-2 @min-[64rem]/search-workbench:grid-cols-4"
              : "mt-4 min-w-0 space-y-4"
          }
        >
          <legend className="sr-only">常用筛选条件</legend>
          <label
            className={`grid min-w-0 gap-1.5 ${horizontal ? "@min-[40rem]/search-workbench:col-span-2" : ""}`}
          >
            <span className="font-medium">公开号</span>
            <input
              aria-label="公开号"
              aria-describedby={docNumberHintId}
              value={strategy.docNumber || ""}
              maxLength={40}
              onChange={(event) =>
                onChange({ docNumber: event.target.value || undefined })
              }
              placeholder="例如 CN107834116B，留空不限"
              className={controlClass}
            />
            <span
              id={docNumberHintId}
              className="text-xs text-muted-foreground"
            >
              支持纯数字查询，填写后缀可限定文献版本。
            </span>
          </label>
          <label
            className={`grid min-w-0 gap-1.5 ${horizontal ? "@min-[40rem]/search-workbench:col-span-2" : ""}`}
          >
            <span className="font-medium">申请人</span>
            <input
              value={strategy.applicant || ""}
              maxLength={200}
              onChange={(event) =>
                onChange({ applicant: event.target.value || undefined })
              }
              placeholder="输入申请人名称，留空不限"
              className={controlClass}
            />
          </label>
          {(
            [
              { label: "申请日", from: "appDateFrom", to: "appDateTo" },
              { label: "公开日期", from: "dateFrom", to: "dateTo" },
            ] as const
          ).map(({ label, from, to }) => {
            const dateError = Boolean(
              strategy[from] && strategy[to] && strategy[from]! > strategy[to]!,
            );
            const errorId = `${idPrefix}-${from}-error`;
            return (
              <fieldset
                key={from}
                className={
                  horizontal
                    ? "min-w-0 @min-[40rem]/search-workbench:col-span-2"
                    : "min-w-0"
                }
              >
                <legend
                  className={basicOnly ? "sr-only" : "mb-1.5 font-medium"}
                >
                  {label}
                </legend>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
                  <label className="grid min-w-0 gap-1.5">
                    <span
                      className={
                        basicOnly ? "font-medium" : "text-muted-foreground"
                      }
                    >
                      {basicOnly ? `${label}（起始）` : "起始日期"}
                    </span>
                    <input
                      type="date"
                      aria-label={`${label}（起始）`}
                      value={strategy[from] || ""}
                      max={strategy[to] || "9999-12-31"}
                      min="0001-01-01"
                      aria-invalid={dateError || undefined}
                      aria-describedby={dateError ? errorId : undefined}
                      onChange={(event) =>
                        onChange({ [from]: event.target.value || undefined })
                      }
                      className={controlClass}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1.5">
                    <span
                      className={
                        basicOnly ? "font-medium" : "text-muted-foreground"
                      }
                    >
                      {basicOnly ? `${label}（结束）` : "结束日期"}
                    </span>
                    <input
                      type="date"
                      aria-label={`${label}（结束）`}
                      value={strategy[to] || ""}
                      min={strategy[from] || "0001-01-01"}
                      max="9999-12-31"
                      aria-invalid={dateError || undefined}
                      aria-describedby={dateError ? errorId : undefined}
                      onChange={(event) =>
                        onChange({ [to]: event.target.value || undefined })
                      }
                      className={controlClass}
                    />
                  </label>
                </div>
                {dateError ? (
                  <AlertMessage id={errorId} tone="error" className="mt-2">
                    {label}起始日期不能晚于结束日期
                  </AlertMessage>
                ) : (
                  <p className="mt-1.5 text-xs text-muted-foreground">任一日期留空，表示不限制该边界。</p>
                )}
              </fieldset>
            );
          })}
          <div
            className={
              horizontal
                ? "contents"
                : compact ? "contents" : "grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-4"
            }
          >
            <label className="grid gap-1.5">
              <span className="font-medium">专利类型</span>
              <select
                aria-label="专利类型"
                value={kind || ""}
                onChange={(event) =>
                  onChange({
                    kind: (event.target.value || undefined) as Filters["kind"],
                  })
                }
                className={controlClass}
              >
                <option value="">不限</option>
                {kind && kind !== "I" && kind !== "U" && <option value={kind}>{kindLabels[kind]}</option>}
                {Object.entries({ I: "发明专利", U: "实用新型" }).map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label className="grid gap-1.5">
              <span className="font-medium">排序方式</span>
              <select
                aria-label="排序方式"
                value={strategy.sortBy}
                onChange={(event) =>
                  onChange({
                    sortBy: event.target.value as Filters["sortBy"],
                  })
                }
                className={controlClass}
              >
                <option value="pub_date_desc">
                  {basicOnly ? "申请日从新到旧" : "公开日从新到旧"}
                </option>
                <option value="pub_date_asc">
                  {basicOnly ? "申请日从早到晚" : "公开日从早到晚"}
                </option>
                <option value="relevance">相关性从高到低</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            hidden={alwaysEditable}
            onClick={() =>
              onChange({
                docNumber: undefined,
                applicant: undefined,
                dateFrom: undefined,
                dateTo: undefined,
                appDateFrom: undefined,
                appDateTo: undefined,
                kind: undefined,
                sortBy: "pub_date_desc",
              })
            }
            className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            清空高级条件
          </button>
        </fieldset>
      ) : (
        <dl className="mt-3 grid gap-3 text-muted-foreground">
          {[
            ["公开号", formatPublicationNumber({ docNumber: strategy.docNumber }) || "不限"],
            ["申请人", strategy.applicant || "不限"],
            [
              "申请日",
              `${strategy.appDateFrom || "不限"} 至 ${strategy.appDateTo || "不限"}`,
            ],
            [
              "公开日期",
              `${strategy.dateFrom || "不限"} 至 ${strategy.dateTo || "不限"}`,
            ],
            ["专利类型", strategy.kind ? kindLabels[strategy.kind] : "不限"],
            [
              "排序方式",
              strategy.sortBy === "relevance"
                ? "相关性从高到低"
                : strategy.sortBy === "pub_date_asc"
                  ? "公开日从早到晚"
                  : "公开日从新到旧",
            ],
          ].map(([label, value]) => (
            <div key={label} className="grid gap-1">
              <dt className="font-medium text-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </details>
  );
}

const cleared: Filters = {
  docNumber: undefined, applicant: undefined, kind: undefined, sortBy: "relevance",
  dateFrom: undefined, dateTo: undefined, appDateFrom: undefined, appDateTo: undefined,
};

export function PatentFilterDialog({ idPrefix, strategy, disabled, onChange, basicOnly = false }: {
  idPrefix: string;
  strategy: Filters;
  disabled?: boolean;
  onChange: (filters: Filters) => void;
  basicOnly?: boolean;
}) {
  const [draft, setDraft] = useState<Filters | null>(null);
  const invalid = !!draft && (
    (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) ||
    (draft.appDateFrom && draft.appDateTo && draft.appDateFrom > draft.appDateTo)
  );
  const count = [strategy.docNumber, strategy.applicant, strategy.kind, strategy.appDateFrom || strategy.appDateTo,
    strategy.dateFrom || strategy.dateTo, strategy.sortBy !== "relevance"].filter(Boolean).length;
  return (
    <Dialog open={!!draft} onOpenChange={open => setDraft(open ? {
      docNumber: strategy.docNumber, applicant: strategy.applicant, kind: strategy.kind, sortBy: strategy.sortBy,
      dateFrom: strategy.dateFrom, dateTo: strategy.dateTo, appDateFrom: strategy.appDateFrom, appDateTo: strategy.appDateTo,
    } : null)}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" disabled={disabled} className="text-primary">
          <SlidersHorizontal />高级筛选{count ? ` (${count})` : ""}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col gap-3 sm:max-w-[44rem]">
        <DialogHeader>
          <DialogTitle>高级筛选</DialogTitle>
          <DialogDescription>选择检索范围与排序方式。留空的条件不限制结果。</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-1 pb-2">
          {draft && <PatentSearchFilters idPrefix={idPrefix} strategy={draft} editing alwaysEditable compact disabled={disabled}
            basicOnly={basicOnly} onChange={changes => setDraft({ ...draft, ...changes })} />}
        </div>
        <DialogFooter className="flex-row flex-wrap items-center border-t pt-4">
          <Button type="button" className="mr-auto" variant="ghost" onClick={() => setDraft(cleared)}>重置</Button>
          <Button type="button" variant="outline" onClick={() => setDraft(null)}>取消</Button>
          <Button type="button" disabled={disabled || !!invalid} onClick={() => {
            if (draft) onChange(draft);
            setDraft(null);
          }}>应用筛选</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
