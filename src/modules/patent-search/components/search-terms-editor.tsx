"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Lightbulb, Loader2, Plus, Tags, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { IpcCodeBadge, useIpcMeanings } from "./ipc-code-editor";
import { cn } from "@/shared/utils";
import { addKeywordExpansion, normalizeKeywordGroups, type KeywordRelationGroup } from "../domain/formula-builder";

const relatedCategories = [
  ["上位概念", "upperConcepts"],
  ["下位概念", "lowerConcepts"],
  ["同类词", "similarTerms"],
  ["英文同类词", "englishTerms"],
  ["英文简写", "abbreviations"],
] as const;

export function SearchTermsEditor({
  ipcCodes,
  keywords,
  keywordGroups = [],
  onIpcCodesChange,
  onKeywordsChange,
  onError,
  disabled = false,
}: {
  ipcCodes: string[];
  ipcDescriptions?: Record<string, string>;
  keywords: string[];
  keywordGroups?: KeywordRelationGroup[];
  onIpcCodesChange: (codes: string[]) => void;
  onKeywordsChange: (words: string[], groups: KeywordRelationGroup[]) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const [newIpc, setNewIpc] = useState("");
  const [newKeyword, setNewKeyword] = useState("");
  const [activeKeyword, setActiveKeyword] = useState<string | null>(null);
  const [groups, setGroups] = useState<Record<string, string[]>>({});
  const [isRecommending, setIsRecommending] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const ipcLookup = useIpcMeanings(ipcCodes);

  useEffect(() => () => requestRef.current?.abort(), []);
  useEffect(() => {
    if (activeKeyword && !keywords.includes(activeKeyword)) {
      requestRef.current?.abort();
      setActiveKeyword(null);
      setGroups({});
      setIsRecommending(false);
    }
  }, [keywords, activeKeyword]);

  const addIpc = () => {
    const code = newIpc.trim().toUpperCase().replace(/\s/g, "");
    if (
      disabled ||
      !code ||
      ipcCodes.some((item) => item.replace(/\s/g, "").toUpperCase() === code)
    )
      return;
    onIpcCodesChange([...ipcCodes, code]);
    setNewIpc("");
  };
  const addKeyword = (value: string, source?: string) => {
    const word = value.trim();
    if (
      disabled ||
      !word ||
      keywords.some(
        (item) => item.toLocaleLowerCase() === word.toLocaleLowerCase(),
      )
    )
      return;
    const words = [...keywords, word];
    onKeywordsChange(words, source
      ? addKeywordExpansion(words, keywordGroups, source, word)
      : normalizeKeywordGroups(words, keywordGroups));
    setNewKeyword("");
  };
  const recommendRelatedWords = async (keyword: string) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setActiveKeyword(keyword);
    setGroups({});
    setIsRecommending(true);
    try {
      const response = await fetch("/api/report/keyword-recommendation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coreKeyword: keyword, desiredCount: 10 }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "关联词推荐失败");
      if (controller.signal.aborted) return;
      const source = data.data?.groups || {};
      setGroups(
        Object.fromEntries(
          relatedCategories.map(([title, key]) => [
            title,
            Array.isArray(source[key])
              ? source[key].filter(
                  (word: unknown): word is string =>
                    typeof word === "string" && Boolean(word.trim()),
                )
              : [],
          ]),
        ),
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        onError(cause instanceof Error ? cause.message : "关联词推荐失败");
    } finally {
      if (!controller.signal.aborted) setIsRecommending(false);
    }
  };

  return (
    <div className="space-y-6">
      <section
        aria-label="IPC/CPC 分类号"
        className="rounded-xl border bg-card p-4 sm:p-6"
      >
        <div className="mb-4 flex items-center gap-2">
          <FileText className="h-5 w-5 text-primary" />
          <h2 className="font-semibold">
            IPC/CPC{" "}
            <span className="ms-1 text-sm font-normal text-muted-foreground">
              选填，通常 1–5 个
            </span>
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          {ipcCodes.map((code) => (
            <span
              key={code}
              className="inline-flex max-w-full items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-1.5 font-mono text-sm text-primary"
            >
              <IpcCodeBadge code={code} lookup={ipcLookup} />
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onIpcCodesChange(ipcCodes.filter((item) => item !== code))
                }
                aria-label={`删除 ${code}`}
                className="shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
        {ipcCodes.length > 0 && <p className="mt-2 text-xs text-muted-foreground">悬停、聚焦或点击分类号，查看各级分类的中文释义。</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <Input
            aria-label="添加专利分类号"
            disabled={disabled}
            value={newIpc}
            onChange={(event) => setNewIpc(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                addIpc();
              }
            }}
            placeholder="添加 IPC/CPC，例如 G06F16/00"
            className="min-w-0 flex-1"
          />
          <Button
            type="button"
            variant="outline"
            onClick={addIpc}
            disabled={disabled || !newIpc.trim()}
          >
            <Plus className="me-1 h-4 w-4" />
            添加
          </Button>
        </div>
      </section>
      <section
        aria-label="检索关键词"
        className="rounded-xl border bg-card p-4 sm:p-6"
      >
        <div className="mb-4 flex items-center gap-2">
          <Tags className="h-5 w-5 text-primary" />
          <h2 className="font-semibold">
            关键词{" "}
            <span className="ms-1 text-sm font-normal text-muted-foreground">
              必填
            </span>
          </h2>
        </div>
        <p className="mb-3 text-sm text-muted-foreground">
          建议保留 3–8 个关键词，复杂方案可适当增加。推荐区添加的扩展词与原词按 OR 分组，独立手动添加的词按 AND 连接。
        </p>
        <div className="flex flex-wrap gap-2">
          {keywords.map((word) => (
            <span
              key={word}
              className={cn(
                "inline-flex max-w-full items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
                activeKeyword === word
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-primary/30 bg-primary/5",
              )}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => recommendRelatedWords(word)}
                aria-label={`获取 ${word} 的关联词`}
                className="break-words text-start focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
              >
                {word}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onKeywordsChange(keywords.filter((item) => item !== word), normalizeKeywordGroups(keywords.filter((item) => item !== word), keywordGroups))
                }
                aria-label={`删除 ${word}`}
                className="shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Input
            aria-label="添加检索关键词"
            disabled={disabled}
            value={newKeyword}
            onChange={(event) => setNewKeyword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                addKeyword(newKeyword);
              }
            }}
            placeholder="手动添加关键词"
            className="min-w-0 flex-1"
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => addKeyword(newKeyword)}
            disabled={disabled || !newKeyword.trim()}
          >
            <Plus className="me-1 h-4 w-4" />
            添加
          </Button>
        </div>
        {activeKeyword && (
          <div
            className="mt-5 rounded-lg bg-muted/60 p-4"
            aria-busy={isRecommending}
          >
            <p
              className="mb-3 flex items-center gap-2 text-sm font-medium"
              role="status"
            >
              <Lightbulb className="h-4 w-4 text-primary" />
              {isRecommending
                ? "AI 正在推荐关联词…"
                : `“${activeKeyword}”的 AI 关联词`}
              {isRecommending && <Loader2 className="h-4 w-4 animate-spin" />}
            </p>
            {!isRecommending && (
              <div className="space-y-3">
                {relatedCategories.map(([title]) => (
                  <div key={title}>
                    <p className="mb-1.5 text-xs text-muted-foreground">
                      {title}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {groups[title]?.length ? (
                        [...new Set(groups[title])].map((word) => (
                          <button
                            type="button"
                            key={word}
                            disabled={
                              disabled ||
                              keywords.some(
                                (item) =>
                                  item.toLocaleLowerCase() ===
                                  word.trim().toLocaleLowerCase(),
                              )
                            }
                            onClick={() => addKeyword(word, activeKeyword)}
                            className="max-w-full break-words rounded-md border bg-background px-2.5 py-1 text-start text-sm hover:border-primary hover:text-primary disabled:opacity-50"
                          >
                            <Plus className="me-1 inline h-3 w-3" />
                            {word}
                          </button>
                        ))
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          暂无推荐
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
