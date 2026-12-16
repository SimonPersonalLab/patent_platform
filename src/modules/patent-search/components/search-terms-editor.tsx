"use client";

import { useEffect, useRef, useState } from "react";
import { Check, FileText, Lightbulb, Loader2, Plus, Tags, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { IpcCodeBadge, useIpcMeanings } from "./ipc-code-editor";
import { KeywordEvidence } from "./keyword-evidence";
import type { WordEvidence } from "../server/services/keyword-recommendation/evidence";
import { IpcRecommendations } from "./ipc-recommendations";
import { cn } from "@/shared/utils";
import { addKeywordExpansion, normalizeKeywordGroups, type KeywordRelationGroup } from "../domain/formula-builder";

const relatedCategories = [
  ["同义词", "similarTerms"],
  ["同位词", "coordinateTerms"],
  ["上位词", "upperConcepts"],
  ["下位词", "lowerConcepts"],
  ["关联词", "relatedTerms"],
  ["英文对译", "englishTerms"],
  ["英文简写", "abbreviations"],
] as const;

export function SearchTermsEditor({
  ipcCodes,
  keywords,
  keywordGroups = [],
  featureText,
  onIpcCodesChange,
  onKeywordsChange,
  onError,
  disabled = false,
}: {
  ipcCodes: string[];
  ipcDescriptions?: Record<string, string>;
  keywords: string[];
  keywordGroups?: KeywordRelationGroup[];
  featureText?: string;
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
  const [editedTerms, setEditedTerms] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<Record<string, WordEvidence>>({});
  const [independent, setIndependent] = useState<string[]>([]);
  const requestRef = useRef<AbortController | null>(null);
  const ipcLookup = useIpcMeanings(ipcCodes);
  const termGroups = normalizeKeywordGroups(keywords, keywordGroups);
  const activeGroup = termGroups.find(group => activeKeyword && group.keywords.includes(activeKeyword));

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
    setEditedTerms(JSON.stringify(words));
    onKeywordsChange(words, source
      ? addKeywordExpansion(words, keywordGroups, source, word)
      : normalizeKeywordGroups(words, keywordGroups));
    if (!source) setNewKeyword("");
  };
  const removeKeyword = (word: string) => {
    const words = keywords.filter(item => item !== word);
    setEditedTerms(JSON.stringify(words));
    onKeywordsChange(words, normalizeKeywordGroups(words, keywordGroups));
  };
  const recommendRelatedWords = async (keyword: string) => {
    requestRef.current?.abort();
    if (activeKeyword === keyword) {
      setActiveKeyword(null);
      setIsRecommending(false);
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    setActiveKeyword(keyword);
    setGroups({});
    setIsRecommending(true);
    setEvidence({});
    setIndependent([]);
    try {
      const response = await fetch("/api/report/keyword-recommendation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coreKeyword: keyword, desiredCount: 10, featureText: (featureText || keywords.join("、")).slice(0, 2000) }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "关联词推荐失败");
      if (controller.signal.aborted) return;
      const source = data.data?.groups || {};
      const seen = new Set([keyword.toLocaleLowerCase()]);
      const candidates: Record<string, string[]> = {};
      for (const [title, key] of relatedCategories) {
        candidates[title] = [];
        if (!Array.isArray(source[key])) continue;
        for (const raw of source[key]) {
          const word = typeof raw === "string" ? raw.trim() : "";
          if (!word || seen.has(word.toLocaleLowerCase())) continue;
          seen.add(word.toLocaleLowerCase());
          candidates[title].push(word);
        }
      }
      setGroups(candidates);
      setEvidence(data.data?.evidence || {});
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
        {editedTerms === JSON.stringify(keywords) && <IpcRecommendations
          keywords={keywords} groups={termGroups.map(group => group.keywords)} featureText={featureText} selected={ipcCodes} disabled={disabled}
          onAdd={code => onIpcCodesChange([...ipcCodes, code])} />}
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
          建议保留 3–8 个关键词，复杂方案可适当增加。手动添加的关键词按 AND 连接。
        </p>
        {keywords.length > 0 && <p className="mb-2 text-xs leading-5 text-muted-foreground">
          <span className="mr-2 font-medium text-primary">语义扩展</span>
          点击关键词可查看同义词、同位词、上位词和下位词。
        </p>}
        <div className="flex flex-wrap gap-2">
          {termGroups.map(group => (
            <span
              key={group.keywords[0]}
              role="group"
              aria-label={group.keywords.join(` ${group.operator} `)}
              className={cn(
                "inline-flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
                activeGroup === group
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-primary/30 bg-primary/5",
              )}
            >
              {group.keywords.map((word, index) => (
                <span key={word} className="inline-flex min-w-0 max-w-full items-center gap-2">
                  {index > 0 && <span className="shrink-0">{group.operator}</span>}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => recommendRelatedWords(word)}
                    aria-label={`获取 ${word} 的关联词`}
                    aria-expanded={activeKeyword === word}
                    title={activeKeyword === word ? "收起语义扩展" : "查看语义扩展"}
                    className="min-w-0 text-start [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                  >
                    {word}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => removeKeyword(word)}
                    aria-label={`删除 ${word}`}
                    className="shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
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
                        groups[title].map((word) => {
                          const existing = keywords.find(item => item.toLocaleLowerCase() === word.toLocaleLowerCase());
                          // 只允许取消来源词组中的扩展词，独立录入的词和其他组保持不变。
                          const separate = ["上位词", "下位词", "关联词"].includes(title);
                          const selected = !!existing && existing !== activeKeyword &&
                            (separate ? independent.includes(existing) : !!activeGroup?.keywords.slice(1).includes(existing));
                          return <button
                            type="button"
                            key={word}
                            aria-pressed={selected}
                            disabled={disabled || (!!existing && !selected)}
                            title={existing && !selected ? "该词已在检索条件中" : undefined}
                            onClick={() => {
                              if (separate) setIndependent(selected ? independent.filter(x => x !== word) : [...independent, word]);
                              if (selected) removeKeyword(existing);
                              else if (separate) {
                                const words = [...keywords, word];
                                setEditedTerms(JSON.stringify(words));
                                onKeywordsChange(words, normalizeKeywordGroups(words, keywordGroups));
                              } else addKeyword(word, activeKeyword);
                            }}
                            className="max-w-full rounded-md border bg-background px-2.5 py-1 text-start text-sm [overflow-wrap:anywhere] hover:border-primary hover:text-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-50"
                          >
                            {selected ? <Check aria-hidden="true" className="me-1 inline h-3 w-3" /> : <Plus aria-hidden="true" className="me-1 inline h-3 w-3" />}
                            {word}
                          </button>;
                        })
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          暂无推荐
                        </span>
                      )}
                    </div>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">上位词、下位词和关联词单独用 AND 连接，其他候选确认后与原词用 OR 连接。再次点击即可移除。</p>
                {!!Object.keys(evidence).length && <KeywordEvidence key={activeKeyword} selected={keywords} entries={Object.entries(evidence).map(([term, item]) => ({ term, evidence: item }))} />}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
