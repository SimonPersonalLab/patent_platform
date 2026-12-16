"use client";

import { useEffect, useState } from "react";
import type { IpcEvidence } from "../server/ipc/rank";
import type { Trial } from "../server/search/recommendation-corpus";
import { RecommendationFeedback } from "./recommendation-feedback";
import { Check } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { MAX_FORMULA_KEYWORDS } from "../domain/formula-builder";
import { normalizeIpc } from "../domain/query";

type Recommendations = {
  items: { code: string; description: string; evidence?: IpcEvidence }[];
  progress?: { state: string; ready: number; total: number };
  refreshing?: boolean;
  trials?: Trial[];
  unverified: boolean;
  warning?: string;
};

/** 只为用户刚编辑的正向词推荐，不把异步返回的候选直接写入检索条件。 */
export function IpcRecommendations({ keywords, featureText, groups, selected, disabled, onAdd }: {
  groups?: string[][];
  keywords: string[];
  featureText?: string;
  selected: string[];
  disabled: boolean;
  onAdd: (code: string) => void;
}) {
  const words = [...new Set(keywords.map(term => term.trim()).filter(Boolean))];
  if (!words.length || words.length > MAX_FORMULA_KEYWORDS ||
      words.some(term => term.length > 100 || !/[\p{L}\p{N}]/u.test(term))) return null;
  const body = JSON.stringify({ keywords: words, groups, featureText: featureText?.slice(0, 2000) });
  return <RecommendationList key={body} body={body} selected={selected} disabled={disabled} onAdd={onAdd} />;
}

let pendingStatus: Promise<Recommendations["progress"]> | undefined;
function readStatus() {
  // 多个关键词行共享同一次状态读取，轮询不触发模型调用。
  return pendingStatus ??= fetch("/api/report/ipc-recommendations", {
    cache: "no-store", signal: AbortSignal.timeout(5000),
  }).then(response => response.ok ? response.json() : undefined)
    .catch(() => undefined).finally(() => { pendingStatus = undefined; });
}

export function RecommendationEvidence({ result, selected, disabled, onAdd, initial }: {
  initial?: boolean;
  result: Recommendations; selected: Set<string>; disabled: boolean; onAdd: (code: string) => void;
}) {
  const items = result.items.filter(item => item.evidence);
  if (!items.length) return null;
  const sample = items[0].evidence?.sample;
  const families = items[0].evidence?.families;
  const parents = new Set(items.flatMap(item => item.evidence?.parents || []));
  return <details className="w-full min-w-0 space-y-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
    <summary className="cursor-pointer text-primary">{initial ? "初次推荐依据与试检索" : "推荐依据与试检索"}</summary>
    <p>{sample === undefined ? "专利统计暂不可用" : !sample ? "专利库未命中相似文献" :
      `相似样本 ${sample} 条，其中 ${families || 0} 条按同族去重，其余按文献去重`}</p>
    {items.map(({ code, evidence }) => <p key={code}>{code} · 综合分 {evidence?.score}
      {evidence && ` · 字典匹配 ${evidence.lexical}`}
      {evidence?.similarity !== undefined && ` · 语义相似度 ${evidence.similarity}`}
      {!!sample && ` · 相似样本命中 ${evidence?.support}/${sample}`}</p>)}
    {!!parents.size && <div className="flex flex-wrap items-center gap-1">可选上级分类（按编号前缀匹配）
      {[...parents].map(code => <Button key={code} type="button" size="sm" variant="outline"
        disabled={disabled || selected.has(code) || selected.size >= 10} onClick={() => onAdd(code)}>
        {selected.has(code) ? "已添加" : "+"} {code}
      </Button>)}
    </div>}
    {result.trials?.length ? <>
      <p>以下为独立的候选组合，仅试查标题、摘要和权利要求。命中数不代表相关文献数。</p>
      {result.trials.map(trial => <p key={trial.label}>{trial.label} · {trial.formula} · {trial.count} 篇
        {trial.inspected > 0 && `，前 ${trial.inspected} 篇中 ${trial.matched} 篇标题或摘要覆盖全部词组`}</p>)}
      {result.trials.some(row => row.count === 0) && <p>部分组合无命中，可先放宽分类或移除次要条件。</p>}
    </> : !result.refreshing && <p>试检索统计暂不可用。</p>}
    {!initial && <RecommendationFeedback kind="ipc" offered={items.map(item => item.code)} selected={[...selected]} />}
  </details>;
}

function useRecommendations(body: string) {
  const [result, setResult] = useState<Recommendations | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout>;
    let polls = 0;
    let refreshed = false;
    async function checkProgress() {
      const progress = await readStatus();
      if (controller.signal.aborted) return;
      if (progress?.state === "ready") {
        refreshed = true;
        await request();
        return;
      }
      if (++polls >= 60 || progress?.state === "failed") {
        setError("部分向量尚未就绪，已保留当前候选。");
        return;
      }
      if (progress?.total) setResult(old => old && ({ ...old, progress }));
      poll = setTimeout(checkProgress, 2500);
    }
    async function request() {
      try {
        const response = await fetch("/api/report/ipc-recommendations", {
          method: "POST", headers: { "Content-Type": "application/json" }, body,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(135_000)]),
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(data?.items)) {
          setError(data?.error || "IPC 推荐暂不可用，已保留原分类号。");
          return;
        }
        setResult(data);
        if (data.refreshing && !refreshed) poll = setTimeout(checkProgress, 2500);
        if (data.refreshing && refreshed) setError("向量仍在加载，已保留当前候选。");
      } catch {
        if (!controller.signal.aborted) setError("IPC 推荐暂不可用，已保留原分类号。");
      }
    }
    const timer = setTimeout(request, attempt ? 0 : 650);
    return () => { clearTimeout(timer); clearTimeout(poll); controller.abort(); };
  }, [body, attempt]);
  const progress = result?.refreshing && result.progress?.total
    ? ` IPC 向量 ${result.progress.ready}/${result.progress.total}，就绪后自动刷新。` : "";
  return { result, error, progress, retry: () => { setError(""); setAttempt(value => value + 1); } };
}

type RowProps = {
  selected: string[];
  disabled: boolean;
  featureText?: string;
  objectMethod?: string;
  onToggle: (code: string, included: boolean) => void;
};

/** 每个词的请求跟随该行挂载和卸载，增删其他词或选择分类号都不重发。 */
export function IpcRecommendationRows({ keywords, ...props }: RowProps & { keywords: string[] }) {
  if (!keywords.length) return null;
  return (
    <section aria-label="根据新增关键词推荐 IPC" className="min-w-0 space-y-2 text-sm">
      <div className="space-y-2 rounded-lg border p-3">
        {keywords.map(word => <KeywordIpcRow key={JSON.stringify([word, props.featureText, props.objectMethod])} word={word} {...props} />)}
      </div>
      {props.selected.length >= 10 && <p className="text-xs text-muted-foreground">最多可选 10 个分类号，取消后可继续添加。</p>}
    </section>
  );
}

function KeywordIpcRow({ word, featureText, objectMethod, selected, disabled, onToggle }: RowProps & { word: string }) {
  const { result, error, progress, retry } = useRecommendations(JSON.stringify({ keywords: [word], featureText: featureText?.slice(0, 2000), objectMethod }));
  const codes = new Set(selected.map(normalizeIpc));
  const warning = result?.warning || (result?.unverified ? "模型推荐，未经字典核实，请核对后使用。" : "");
  return (
    <div role="group" aria-label={`${word} 推荐 IPC`}
      className="grid min-w-0 grid-cols-[minmax(0,min(27%,9rem))_minmax(0,1fr)] items-start gap-2 sm:gap-4">
      <span className="pt-1.5 font-medium leading-5 [overflow-wrap:anywhere]">{word}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {result?.items.map(({ code, description }) => {
          const included = codes.has(normalizeIpc(code));
          return (
            <Button key={code} type="button" size="sm" variant={included ? "default" : "outline"}
              className="h-auto min-h-8 max-w-full gap-1 px-2 font-mono text-xs whitespace-normal [overflow-wrap:anywhere]"
              title={description || code} aria-pressed={included}
              aria-label={included ? `取消推荐分类号 ${code}` : `添加推荐分类号 ${code}`}
              disabled={disabled || (!included && codes.size >= 10)} onClick={() => onToggle(code, included)}>
              {included && <Check className="size-3.5" aria-hidden="true" />}{code}
            </Button>
          );
        })}
        {result && <RecommendationEvidence result={result} selected={codes} disabled={disabled} onAdd={code => onToggle(code, false)} />}
        {(error || !result?.items.length || warning || progress) && (
          <div role="status" className="w-full text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {error || warning || (result ? "没有匹配的 IPC 分类号" : "正在匹配 IPC 分类号…")}{!error && progress}
            {error && <Button type="button" size="sm" variant="ghost" className="text-primary"
              disabled={disabled} onClick={retry}>重试推荐</Button>}
          </div>
        )}
      </div>
    </div>
  );
}

function RecommendationList({ body, selected, disabled, onAdd }: {
  body: string;
  selected: string[];
  disabled: boolean;
  onAdd: (code: string) => void;
}) {
  const { result, error, progress, retry } = useRecommendations(body);
  const codes = new Set(selected.map(code => code.toUpperCase().replace(/\s/g, "")));
  return (
    <section aria-label="根据关键词推荐 IPC" className="mt-2 min-w-0 space-y-2 text-sm">
      <div role="status" className="text-muted-foreground">
        {error || (!result ? "正在匹配 IPC 分类号…" : result.items.length
          ? "根据当前关键词推荐 IPC，点击即可加入检索条件。"
          : result.warning || "没有匹配的 IPC 分类号。")}
        {result?.unverified && !result.warning && <p>模型推荐，未经字典核实，请核对后使用。</p>}
        {result?.warning && result.items.length > 0 && <p>{result.warning}</p>}
        {!error && progress}
        {error && <Button type="button" size="sm" variant="ghost" disabled={disabled}
          onClick={retry}>重试推荐</Button>}
      </div>
      {result?.items.map(({ code, description }) => {
        const included = codes.has(code);
        return <div key={code} className="flex min-w-0 items-start gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled || included || codes.size >= 10}
            aria-label={included ? `${code} 已添加` : `添加推荐分类号 ${code}`} onClick={() => onAdd(code)}>
            {included ? "已添加" : "+"} {code}
          </Button>
          <span className="min-w-0 pt-1 text-xs leading-5 [overflow-wrap:anywhere]">{description}</span>
        </div>;
      })}
      {result && <RecommendationEvidence result={result} selected={codes} disabled={disabled} onAdd={onAdd} />}
      {codes.size >= 10 && <p className="text-muted-foreground">已达到 10 个分类号上限。</p>}
    </section>
  );
}
