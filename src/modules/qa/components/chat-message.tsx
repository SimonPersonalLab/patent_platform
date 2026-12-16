"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { cn } from "@/shared/utils";
import { ChevronUp, Lightbulb, ArrowUpRight } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkCitationSuperscript } from "../../../shared/markdown/citations";
import type { RagResult, RagSource } from "@/modules/qa/contracts/rag";
import { PatentText } from "@/modules/patents/components/patent-text";
import { createPublicationTextFormatter, formatPublicationNumber } from "@/modules/patents/domain/patent-number";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  requestError?: string;
  timestamp: Date;
  tool?: string;
  rag?: RagResult;
}

interface ChatMessageProps {
  message: Message;
  onAsk?: (question: string) => void;
  busy?: boolean;
}

type SourceFileGroup = {
  key: string;
  title: string;
  sources: RagSource[];
};

function groupSourcesByFile(sources: RagSource[]): SourceFileGroup[] {
  const groups = new Map<string, SourceFileGroup>();
  for (const source of sources) {
    const key = `${source.knowledgeBaseId}:${source.knowledgeId}`;
    const group = groups.get(key);
    if (group) group.sources.push(source);
    else groups.set(key, { key, title: source.title, sources: [source] });
  }
  return [...groups.values()];
}

function CollapseCitationButton({
  label,
  name,
}: {
  label: string;
  name: string;
}) {
  return (
    <button
      type="button"
      aria-label={`${label}：${name}`}
      className="mt-3 flex min-h-9 w-full items-center justify-center gap-1 border-t border-border pt-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      onClick={(event) => {
        const details = event.currentTarget.closest("details");
        if (!details) return;
        const summary = details.querySelector("summary");
        details.open = false;
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView({ block: "nearest" });
      }}
    >
      <ChevronUp className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}

export function ChatMessage({ message, onAsk, busy }: ChatMessageProps) {
  const isUser = message.role === "user";
  // 保留正文引用编号，兼容历史记录和流式结果的不同返回顺序。
  const citedPatents = (message.rag?.patents || [])
    .map(patent => ({ ...patent, docNumber: formatPublicationNumber(patent) }))
    .sort((a, b) => a.number - b.number);
  const sourceFiles = message.rag
    ? groupSourcesByFile(message.rag.sources)
    : [];
  const otherCandidates = (message.rag?.retrievedPatents || []).filter(
    (candidate) =>
      !message.rag?.patents?.some((patent) => patent.id === candidate.id),
  );
  const formatCitations = createPublicationTextFormatter(citedPatents);

  return (
    <div
      className={cn(
        "studio-message w-full py-4",
        isUser ? "studio-message-user" : "studio-message-assistant",
      )}
    >
      <div className="studio-chat-column">
        <div className={cn("min-w-0 space-y-2", isUser && "ml-auto w-fit max-w-[90%] rounded-[1.4rem] bg-muted px-5 py-3 sm:max-w-[82%]")}>
          <span className="sr-only">{isUser ? "你" : "专利智能助手"}</span>
          <div className="flex items-center gap-2 empty:hidden">
            {!isUser && message.rag?.turnNumber && (
              <span className="text-xs text-muted-foreground">
                第 {message.rag.turnNumber} 轮回答
              </span>
            )}
            {message.tool && (
              <span className="text-xs text-muted-foreground">
                {message.tool}
              </span>
            )}
          </div>
          <div data-answer-body={!isUser ? "" : undefined} className="studio-message-copy text-foreground">
            <ReactMarkdown
              remarkPlugins={
                isUser ? [remarkGfm] : [remarkGfm, () => remarkCitationSuperscript(formatCitations)]
              }
              components={{
                sup: ({ node, ...props }) => (
                  <sup
                    className="static ml-0.5 whitespace-nowrap align-super text-[0.7em] leading-none font-medium text-primary"
                    {...props}
                  />
                ),
                table: ({ node, ...props }) => (
                  <div className="my-4 max-w-full overflow-x-auto rounded-lg border border-border">
                    <table
                      className="w-full border-collapse text-left text-sm"
                      {...props}
                    />
                  </div>
                ),
                thead: ({ node, ...props }) => (
                  <thead className="bg-muted/70" {...props} />
                ),
                th: ({ node, ...props }) => (
                  <th
                    scope="col"
                    className="min-w-28 border-b border-border px-4 py-3 align-top font-semibold [&:not(:last-child)]:border-r"
                    {...props}
                  />
                ),
                td: ({ node, ...props }) => (
                  <td
                    className="min-w-28 border-b border-border px-4 py-3 align-top break-words [&:not(:last-child)]:border-r"
                    {...props}
                  />
                ),
                tr: ({ node, ...props }) => (
                  <tr className="last:[&>td]:border-b-0" {...props} />
                ),
                blockquote: ({ node, ...props }) => (
                  <blockquote
                    className="my-3 border-l-2 border-primary/30 pl-3 text-sm text-muted-foreground"
                    {...props}
                  />
                ),
              }}
            >
              {message.content}
            </ReactMarkdown>
            {message.requestError && (
              <AlertMessage tone="error" className={message.content ? "mt-3" : undefined}>
                {message.requestError}
              </AlertMessage>
            )}
            {!isUser && <span data-answer-end="" className="block h-0" aria-hidden="true" />}
          </div>
          {message.rag &&
            message.rag.sources.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
                <p>
                  本轮引用资料 · {sourceFiles.length} 个文件 · {message.rag.sources.length} 个片段
                </p>
                {sourceFiles.map((file) => (
                  <details
                    key={file.key}
                    className="rounded-md border border-border px-3 py-2"
                  >
                    <summary className="cursor-pointer text-foreground">
                      [{file.sources.map((source) => source.number).join(", ")}]{" "}
                      {file.title} · {file.sources.length} 个引用片段
                    </summary>
                    <div className="mt-2 space-y-2">
                      {file.sources.map((source) => (
                        <details
                          key={source.id}
                          className="rounded border border-border/70 px-2 py-1.5"
                        >
                          <summary className="cursor-pointer text-foreground">
                            [{source.number}] 命中片段
                          </summary>
                          <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">
                            {source.content}
                          </p>
                          <CollapseCitationButton
                            label="收起片段"
                            name={`引用 ${source.number}`}
                          />
                        </details>
                      ))}
                    </div>
                    <CollapseCitationButton
                      label="收起引用资料"
                      name={file.title}
                    />
                  </details>
                ))}
              </div>
            )}
          {message.rag?.retrievedPatents?.length === 0 && (
            <AlertMessage>本轮已检索专利库，未找到匹配专利。</AlertMessage>
          )}
          {!!message.rag?.patents?.length && (
            <div className="space-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
              <p>
                本轮引用专利 · {message.rag.patents.length} 件 ·
                来源：本地专利库
              </p>
              {citedPatents.map((patent) => (
                <details
                  key={patent.id}
                  className="rounded-md border border-border px-3 py-2"
                >
                  <summary className="cursor-pointer text-foreground">
                    [专利{patent.number}] {patent.docNumber} · <PatentText>{patent.title}</PatentText>
                  </summary>
                  <p className="mt-2 break-words">
                    {patent.docNumber}
                    {patent.kind ? `（文献类型 ${patent.kind}）` : ""} ·{" "}
                    {patent.applicant || "申请人未收录"} · 申请日：
                    {patent.appDate || "未收录"}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">
                    摘要：<PatentText>{patent.abstract || "未收录"}</PatentText>
                  </p>
                  {patent.material ? (
                    <div>
                      {patent.reading && (
                        <p className="mt-2">
                          {patent.reading.complete
                            ? `本次已读取全部已收录${patent.readScope === "claims" ? "权利要求" : patent.readScope === "description" ? "说明书" : "权利要求及说明书"}`
                            : `本次按问题选读 ${patent.reading.selected.length}/${patent.reading.totalChunks} 段，未读取全部正文`}
                          ；各段标有原文章节及字符位置。
                        </p>
                      )}
                      <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">
                        <PatentText>{patent.material}</PatentText>
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2">本轮依据为基本信息和摘要。</p>
                  )}
                  {onAsk && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onAsk(
                          `请解释专利 ${patent.docNumber}（${patent.title}）的技术方案。`,
                        )
                      }
                      className="mt-2 rounded border border-border px-3 py-2 text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      解释该专利
                    </button>
                  )}
                  <CollapseCitationButton
                    label="收起专利引用"
                    name={`${patent.docNumber} ${patent.title}`}
                  />
                </details>
              ))}
              <p>
                以上为本轮引用的专利资料，不代表完整统计；正文读取范围见各条来源，当前法律状态需另行查询。
              </p>
              {onAsk && message.rag.patents.length >= 2 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onAsk(
                      `请比较专利 ${citedPatents[0].docNumber} 与 ${citedPatents[1].docNumber} 的技术方案，标明证据范围。`,
                    )
                  }
                  className="rounded border border-border px-3 py-2 text-foreground hover:bg-muted disabled:opacity-50"
                >
                  比较前两件专利
                </button>
              )}
            </div>
          )}
          {otherCandidates.length > 0 && (
            <details className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer text-foreground">
                本轮其他检索结果 · {otherCandidates.length} 件（未作为回答引用）
              </summary>
              <p className="mt-2">
                以下为本轮返回的候选，保留供核对，不表示均符合问题要求。
              </p>
              {otherCandidates.map((candidate) => (
                <details
                  key={candidate.id}
                  className="mt-2 rounded border border-border px-3 py-2"
                >
                  <summary className="cursor-pointer text-foreground">
                    {formatPublicationNumber(candidate)} · {candidate.title}
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    摘要：{candidate.abstract || "未收录"}
                  </p>
                  <CollapseCitationButton
                    label="收起检索结果"
                    name={candidate.title}
                  />
                </details>
              ))}
              <CollapseCitationButton
                label="收起其他检索结果"
                name="本轮候选"
              />
            </details>
          )}
          {message.rag?.inheritedSources &&
            (!!message.rag.patents?.length || !!message.rag.sources.length) && (
              <AlertMessage>部分引用沿用本会话前文已保存的资料。</AlertMessage>
            )}
          {[...new Set(message.rag?.notices)].map((notice) => (
            <AlertMessage key={notice}>{notice}</AlertMessage>
          ))}
          {!isUser && onAsk && !!message.rag?.followUpQuestions?.length && (
            <section aria-label="继续问" className="mt-4 rounded-lg border border-border bg-muted/30 p-3">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Lightbulb className="h-4 w-4" aria-hidden="true" />继续问
              </p>
              <div className="flex flex-col gap-2">
                {message.rag.followUpQuestions.map(formatCitations).map((question) => (
                  <button key={question} type="button" disabled={busy} onClick={() => onAsk(question)}
                    className="flex min-h-10 items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50">
                    <span className="break-words">{question}</span>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
