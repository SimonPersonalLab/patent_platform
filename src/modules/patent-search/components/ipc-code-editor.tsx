"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertMessage } from "@/shared/ui/alert";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/shared/ui/hover-card";
import type { IpcMeanings } from "../contracts/ipc";

type IpcLookup = IpcMeanings & {
  key: string;
  status: "loading" | "ready" | "error";
};
const emptyMeanings: IpcMeanings = { descriptions: {}, ancestors: {} };

export const normalizeIpcMeaningCode = (code: string) =>
  code
    .replace(/\s+/g, "")
    .replace(/\(\d{4}\.\d{2}\)$/, "")
    .toUpperCase();

/** 只读取中文分类字典；按接口上限批量查询，切换页面或编辑时取消旧请求。 */
export function useIpcMeanings(codes: string[]): IpcLookup {
  const key = JSON.stringify(
    [...new Set(codes.map(normalizeIpcMeaningCode))]
      .filter((code) =>
        /^[A-HY](?:\d{2}(?:[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?)?)?$/.test(code),
      )
      .sort(),
  );
  const [lookup, setLookup] = useState<IpcLookup>({
    key: "", ...emptyMeanings, status: "loading",
  });
  useEffect(() => {
    const controller = new AbortController();
    const items: string[] = JSON.parse(key);
    if (!items.length) return;
    const timer = setTimeout(() => {
      const batches: string[][] = [];
      for (let i = 0; i < items.length; i += 20)
        batches.push(items.slice(i, i + 20));
      void Promise.all(
        batches.map(async (batch) => {
          const response = await fetch("/api/report/ipc-meanings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ codes: batch }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("IPC 字典读取失败");
          return (await response.json()) as IpcMeanings;
        }),
      )
        .then((results) => {
          if (!controller.signal.aborted)
            setLookup({
              key,
              descriptions: Object.assign({}, ...results.map(item => item.descriptions)),
              ancestors: Object.assign({}, ...results.map(item => item.ancestors)),
              status: "ready",
            });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setLookup({ key, ...emptyMeanings, status: "error" });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);
  return lookup.key === key
    ? lookup
    : { key, ...emptyMeanings, status: key === "[]" ? "ready" : "loading" };
}

function ipcLevel(code: string) {
  if (code.length === 1) return "部";
  if (code.length === 3) return "大类";
  if (code.length === 4) return "小类";
  if (!code.includes("/")) return "组号";
  return code.endsWith("/00") ? "大组" : "小组";
}

export function IpcCodeBadge({
  code,
  lookup,
  side = "top",
}: {
  code: string;
  lookup: ReturnType<typeof useIpcMeanings>;
  side?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const normalized = normalizeIpcMeaningCode(code);
  const path = [
    ...(lookup.ancestors[normalized] || []),
    { code: normalized, description: lookup.descriptions[normalized] },
  ];
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={200} closeDelay={180}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={`${code} 中文含义`}
          aria-describedby={open ? contentId : undefined}
          onClick={() => setOpen(true)}
          onKeyDown={event => {
            const card = contentRef.current;
            if (!card || card.scrollHeight <= card.clientHeight) return;
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              card.scrollBy(0, event.key === "ArrowUp" ? -48 : 48);
            }
          }}
          onPointerUp={event => {
            if (event.pointerType === "touch") setOpen(true);
          }}
          className="max-w-full cursor-help break-all rounded-md border border-border bg-muted px-2 py-1 font-mono text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {code}
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        id={contentId}
        ref={contentRef}
        role="tooltip"
        side={side}
        sideOffset={8}
        collisionPadding={12}
        className="max-h-[min(75dvh,var(--radix-hover-card-content-available-height))] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl p-0 text-left text-sm font-normal whitespace-normal break-words shadow-lg"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-popover px-4 py-2.5">
          <span className="shrink-0 font-semibold">IPC 分类路径</span>
          <span className="break-all font-mono text-xs text-muted-foreground">{normalized}</span>
        </div>
        <div className="px-3 pt-3">
          <p className="text-xs leading-5 text-muted-foreground">
            系统根据关键词和技术特征推荐 IPC 分类号，暂不支持根据已有分类号推荐其他分类号。
          </p>
        </div>
        <ol className="px-2 py-2">
          {path.map(({ code: symbol, description }) => (
            <li
              key={symbol}
              aria-current={symbol === normalized ? "true" : undefined}
              className="group relative grid grid-cols-[minmax(0,6.75rem)_1fr] gap-2 rounded-lg py-2 pr-2 pl-7 leading-5 before:absolute before:top-0 before:bottom-0 before:left-3 before:w-px before:bg-border first:before:top-4 last:before:bottom-[calc(100%-1rem)] aria-current:bg-primary/5"
            >
              <span aria-hidden="true" className="absolute top-3 left-3 size-2 -translate-x-[calc(50%-0.5px)] rounded-full bg-muted-foreground/50 ring-2 ring-popover group-aria-current:bg-primary" />
              <span className="flex flex-col gap-0.5">
                <span className="font-mono text-xs font-semibold break-all group-aria-current:text-primary">{symbol}</span>
                <span className="text-xs text-muted-foreground">{ipcLevel(symbol)}</span>
              </span>
              {description ? (
                <span className="min-w-0 self-center group-aria-current:font-medium">{description}</span>
              ) : (
                <AlertMessage className="col-span-2 px-3 py-2" loading={lookup.status === "loading"}
                  tone={lookup.status === "error" ? "error" : "info"}>
                  {lookup.status === "loading" ? "正在读取中文释义…"
                    : lookup.status === "error" ? "暂时无法读取 IPC 中文释义，请稍后重试"
                    : "字典暂未收录该分类号的中文释义"}
                </AlertMessage>
              )}
            </li>
          ))}
        </ol>
      </HoverCardContent>
    </HoverCard>
  );
}

export function IpcCodeList({ codes }: { codes: string[] }) {
  const lookup = useIpcMeanings(codes);
  return codes.map(code => <IpcCodeBadge key={code} code={code} lookup={lookup} />);
}

export function IpcCodeEditor({
  value,
  onChange,
  disabled,
  lookup,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  lookup: ReturnType<typeof useIpcMeanings>;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const codes = [
    ...new Set(
      value
        .split(/[、,，;；\n\r]+/)
        .map((code) => code.trim())
        .filter(Boolean),
    ),
  ];
  const showInput = editing || !codes.length;
  return (
    <div className="grid min-w-0 gap-2 text-xs font-medium">
      <div className="flex min-h-4 items-center justify-between gap-2">
        <span id={`${id}-label`}>IPC 分类号</span>
        {!showInput && (
          <button
            type="button"
            disabled={disabled}
            aria-label="编辑 IPC 分类号"
            onClick={() => setEditing(true)}
            className="rounded text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            编辑
          </button>
        )}
      </div>
      {showInput ? (
        <textarea
          id={id}
          aria-label="IPC 分类号"
          aria-describedby={`${id}-help`}
          autoFocus={editing}
          value={value}
          onChange={(event) => {
            setEditing(true);
            onChange(event.target.value);
          }}
          onBlur={() => setEditing(false)}
          disabled={disabled}
          placeholder="例如 H01M10/0562，可留空"
          rows={3}
          className="min-h-10 w-full min-w-0 resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm disabled:opacity-50"
        />
      ) : (
        <div
          role="group"
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-help`}
          className="flex min-h-[4.875rem] flex-wrap content-start items-start gap-2 rounded-md border border-input bg-background p-3"
        >
          {codes.map((code) => (
            <IpcCodeBadge key={code} code={code} lookup={lookup} />
          ))}
        </div>
      )}
      <p
        id={`${id}-help`}
        className="text-xs font-normal text-muted-foreground"
      >
        {showInput
          ? "多个分类号用顿号、逗号或换行分隔，编辑完成后移开焦点即可。"
          : "悬停、聚焦或点击分类号，查看各级分类的中文释义。"}
      </p>
    </div>
  );
}
