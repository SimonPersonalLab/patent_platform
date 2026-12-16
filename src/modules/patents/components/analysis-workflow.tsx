"use client";

import { useMemo, useState } from "react";
import {
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  Lightbulb,
  Search,
  Sparkles,
  Target,
  Wrench,
  Zap,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/shared/ui/collapsible";
import {
  SectionNavigation,
  SectionNavigationButton,
} from "@/shared/ui/section-navigation";
import { cn } from "@/shared/utils";
import { AnalysisMarkdown } from "./analysis-markdown";

export type PatentAnalysisData = {
  fileName: string;
  result: {
    inventionName: string;
    applicationType: "发明" | "实用新型" | "外观设计" | "无法判断";
    technicalField: string;
    technicalProblem: string;
    technicalSolution: string;
    technicalEffect: string;
    technicalOverview?: string;
    customFocus?: string;
    customAnalysis?: string;
  };
  meta: {
    inputTextLength: number;
    analyzedTextLength: number;
    truncated: boolean;
    processingMode?: "full" | "batched";
    batchCount?: number;
    includedSections: string[];
    figureCount?: number;
  };
};

export type PatentAnalysisSummaryData = {
  overview: string;
  commonTechnicalProblems: string[];
  commonTechnicalSolutions: string[];
  technicalEffects: string[];
  differences: string[];
  searchFocus: string[];
  comparisonFocus?: string;
};

type DetailSectionId = "problem" | "solution" | "effect";
type ResultView = "summary" | "details";
type SummarySection = {
  id: string;
  title: string;
  eyebrow: string;
  items: string[];
  icon: typeof Sparkles;
  keywords?: string[];
};

export function AnalysisWorkflow({
  analyses,
  summary,
  hidden,
}: {
  analyses: PatentAnalysisData[];
  summary?: PatentAnalysisSummaryData;
  hidden: boolean;
}) {
  const hasSummary = analyses.length > 1 && Boolean(summary);
  const [selectedView, setView] = useState<ResultView>();
  const view = selectedView ?? (hasSummary ? "summary" : "details");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [openSections, setOpenSections] = useState<
    Record<DetailSectionId, boolean>
  >({
    problem: true,
    solution: true,
    effect: true,
  });
  const selected = analyses[selectedIndex];
  const overview = selected.result.technicalOverview?.trim();
  const excerpt = [
    { label: "技术手段摘录", text: selected.result.technicalSolution },
    { label: "技术问题摘录", text: selected.result.technicalProblem },
    { label: "技术效果摘录", text: selected.result.technicalEffect },
  ].find(({ text }) => text.trim());
  const excerptText = excerpt?.text.trim();
  const insight =
    overview ||
    excerptText?.match(/^[\s\S]*?[。！？]+[”’」』）]*/)?.[0] ||
    excerptText;
  const summarySections = useMemo(
    () => (summary ? createSummarySections(analyses, summary) : []),
    [analyses, summary],
  );
  const previous = () =>
    setSelectedIndex((current) => Math.max(0, current - 1));
  const next = () =>
    setSelectedIndex((current) => Math.min(analyses.length - 1, current + 1));

  const detailSections = [
    {
      id: "problem" as const,
      eyebrow: "AI 技术问题",
      title: "技术问题",
      content: selected.result.technicalProblem,
      icon: Sparkles,
    },
    {
      id: "solution" as const,
      eyebrow: "AI 技术手段",
      title: "技术手段",
      content: selected.result.technicalSolution,
      icon: Wrench,
    },
    {
      id: "effect" as const,
      eyebrow: "AI 技术效果",
      title: "技术效果",
      content: selected.result.technicalEffect,
      icon: Zap,
    },
  ];

  return (
    <main
      hidden={hidden}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {hasSummary && (
        <div className="border-b bg-card/70 px-4 pt-2 sm:px-6 sm:pt-3">
          <div
            role="tablist"
            aria-label="专利解析结果视图"
            className="flex gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === "summary"}
              onClick={() => setView("summary")}
              className={cn(
                "rounded-t-lg border-b-2 px-3 py-2 text-sm transition-colors",
                view === "summary"
                  ? "border-primary bg-primary/5 font-medium text-primary"
                  : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              综合研判
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "details"}
              onClick={() => setView("details")}
              className={cn(
                "rounded-t-lg border-b-2 px-3 py-2 text-sm transition-colors",
                view === "details"
                  ? "border-primary bg-primary/5 font-medium text-primary"
                  : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              专利详情 · {analyses.length}
            </button>
          </div>
        </div>
      )}

      {view === "details" && (
        <div className="border-b bg-card/70 px-4 pt-2 sm:px-6 sm:pt-3">
          <div
            role="tablist"
            aria-label="已解析文件"
            className="flex gap-1 overflow-x-auto"
          >
            {analyses.map((item, index) => (
              <button
                key={item.fileName}
                type="button"
                role="tab"
                aria-selected={selectedIndex === index}
                onClick={() => setSelectedIndex(index)}
                className={cn(
                  "max-w-56 shrink-0 truncate rounded-t-lg border-b-2 px-3 py-2 text-sm transition-colors",
                  selectedIndex === index
                    ? "border-primary bg-primary/5 font-medium text-primary"
                    : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title={item.fileName}
              >
                {item.fileName}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-6 sm:pb-6">
        {view === "summary" && summary ? (
          <SummaryWorkspace
            analyses={analyses}
            summary={summary}
            sections={summarySections}
            onOpenDetails={() => setView("details")}
          />
        ) : (
          <div className="mx-auto max-w-5xl space-y-5 pt-4 sm:space-y-6 sm:pt-6">
            <section className="relative overflow-hidden rounded-2xl border bg-card p-5 shadow-sm sm:p-6">
              <Bot
                className="pointer-events-none absolute -right-5 -top-5 h-32 w-32 text-primary/10 sm:h-40 sm:w-40"
                aria-hidden="true"
              />
              <div className="relative max-w-4xl">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-primary">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
                    <Bot className="h-4 w-4" aria-hidden="true" />
                  </span>
                  {overview ? "AI 技术速览" : (excerpt?.label ?? "专利信息")}
                </div>
                <h2 className="mt-4 break-words text-xl font-semibold tracking-tight text-balance sm:text-2xl">
                  {selected.result.inventionName || selected.fileName}
                </h2>
                <AnalysisMarkdown className="mt-3 max-w-[75ch] text-[15px] leading-7 text-foreground/85 sm:text-base">
                  {insight || "这条解析记录暂无可展示的技术内容。"}
                </AnalysisMarkdown>
                <div className="mt-5 flex flex-wrap gap-2 text-sm">
                  <InfoPill icon={FileText}>
                    {selected.result.applicationType}
                  </InfoPill>
                  {selected.result.technicalField && (
                    <InfoPill icon={Target}>
                      技术领域：
                      {shortenText(selected.result.technicalField, 30)}
                    </InfoPill>
                  )}
                  {selected.meta.figureCount ? (
                    <InfoPill icon={FileText}>
                      {selected.meta.inputTextLength === 0
                        ? "已解析"
                        : "已结合"}{" "}
                      {selected.meta.figureCount} 张图片
                    </InfoPill>
                  ) : null}
                  {selected.meta.processingMode === "batched" && (
                    <InfoPill icon={FileText}>
                      上下文超限后分 {selected.meta.batchCount} 批解析并归并
                    </InfoPill>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-2xl border bg-card shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b px-5 py-4 sm:px-6">
                <div>
                  <h2 className="font-semibold">技术信息速览</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    依次查看本专利要解决的问题、采用的技术手段与实现效果。
                  </p>
                </div>
                {analyses.length > 1 && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="icon-sm"
                      aria-label="上一份专利"
                      onClick={previous}
                      disabled={selectedIndex === 0}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="min-w-12 text-center text-sm tabular-nums text-muted-foreground">
                      {selectedIndex + 1} / {analyses.length}
                    </span>
                    <Button
                      variant="outline"
                      size="icon-sm"
                      aria-label="下一份专利"
                      onClick={next}
                      disabled={selectedIndex === analyses.length - 1}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
              <div className="divide-y">
                {selected.result.customAnalysis?.trim() && (
                  <section className="px-5 py-5 sm:px-6">
                    <h3 className="font-semibold text-primary">特性解析</h3>
                    {selected.result.customFocus && (
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                        关注方向：{selected.result.customFocus}
                      </p>
                    )}
                    <AnalysisMarkdown className="mt-3 leading-7">
                      {selected.result.customAnalysis}
                    </AnalysisMarkdown>
                  </section>
                )}
                {detailSections.map((section) => (
                  <AnalysisDetailCard
                    key={section.id}
                    {...section}
                    open={openSections[section.id]}
                    onOpenChange={(open) =>
                      setOpenSections((current) => ({
                        ...current,
                        [section.id]: open,
                      }))
                    }
                  />
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </main>
  );
}

function SummaryWorkspace({
  analyses,
  summary,
  sections,
  onOpenDetails,
}: {
  analyses: PatentAnalysisData[];
  summary: PatentAnalysisSummaryData;
  sections: SummarySection[];
  onOpenDetails: () => void;
}) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const setSectionOpen = (id: string, open: boolean) =>
    setOpenSections((current) => ({ ...current, [id]: open }));
  const navigateTo = (id: string, button: HTMLButtonElement) => {
    setSectionOpen(id, true);
    // 展开后再定位，避免最后一节仍按折叠时的高度滚动。
    requestAnimationFrame(() => {
      const target = document.getElementById(id);
      const nav = button.closest("nav");
      if (!target || !nav) return;
      target.style.scrollMarginTop = `${nav.offsetHeight}px`;
      target.scrollIntoView({ block: "start" });
      target.focus({ preventScroll: true });
    });
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 pt-4 sm:space-y-6 sm:pt-6">
      <section className="relative overflow-hidden rounded-2xl border bg-card p-5 shadow-sm sm:p-6">
        <Bot
          className="pointer-events-none absolute -right-5 -top-5 h-32 w-32 text-primary/10 sm:h-40 sm:w-40"
          aria-hidden="true"
        />
        <div className="relative max-w-4xl">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-primary">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
              <Bot className="h-4 w-4" aria-hidden="true" />
            </span>
            AI 综合研判
          </div>
          <h2 className="mt-4 text-xl font-semibold tracking-tight text-balance sm:text-2xl">
            已汇总 {analyses.length} 份专利的共性、差异与技术方向
          </h2>
          <p className="mt-3 max-w-[75ch] whitespace-pre-wrap text-[15px] leading-7 text-foreground/85 sm:text-base">
            从集合概况、相同点和不同点理解本批专利，具体结论见下方综合评判。
          </p>
          {summary.comparisonFocus && (
            <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">
              本次对比要求：{summary.comparisonFocus}
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2 text-sm">
            <InfoPill icon={FileText}>{analyses.length} 份专利</InfoPill>
            <InfoPill icon={Target}>{sections.length} 个研判模块</InfoPill>
            <Button variant="secondary" size="sm" onClick={onOpenDetails}>
              查看专利详情
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </section>

      <section className="overflow-clip rounded-2xl border bg-card px-4 shadow-sm sm:px-6">
        <div className="py-4">
          <h2 className="font-semibold">综合研判模块</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            先查看各篇专利在同一维度的解析内容，再查看 AI
            归纳。对比依据为单篇解析结果，不是专利原文逐字引文。
          </p>
        </div>
        <SectionNavigation label="综合研判模块目录">
          {sections.map((section) => (
            <SectionNavigationButton
              key={section.id}
              aria-controls={section.id}
              onClick={(event) => navigateTo(section.id, event.currentTarget)}
            >
              {section.title}
            </SectionNavigationButton>
          ))}
        </SectionNavigation>
        <div className="divide-y">
          {sections.map((section, index) => (
            <SummaryModuleCard
              key={section.id}
              index={index + 1}
              section={section}
              open={openSections[section.id] ?? index < 2}
              onOpenChange={(open) => setSectionOpen(section.id, open)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function AnalysisDetailCard({
  eyebrow,
  title,
  content,
  icon: Icon,
  open,
  onOpenChange,
}: {
  eyebrow: string;
  title: string;
  content: string;
  icon: typeof Sparkles;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <article className="px-5 py-5 sm:px-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-medium text-primary">{eyebrow}</p>
              <h3 className="mt-0.5 text-base font-semibold">{title}</h3>
            </div>
          </div>
          <CollapsibleTrigger
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={`${open ? "收起" : "展开"}${title}`}
          >
            <span className="hidden sm:inline">{open ? "收起" : "展开"}</span>
            {open ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <div className="ml-0 mt-4 border-l-2 border-primary/20 pl-4 sm:ml-12">
            <AnalysisMarkdown className="max-w-[75ch] text-[15px] leading-7 text-foreground/85">
              {content || "原文未披露。"}
            </AnalysisMarkdown>
          </div>
        </CollapsibleContent>
      </article>
    </Collapsible>
  );
}

function SummaryModuleCard({
  index,
  section,
  open,
  onOpenChange,
}: {
  index: number;
  section: SummarySection;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const Icon = section.icon;

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <article
        id={section.id}
        tabIndex={-1}
        aria-label={section.title}
        className="py-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-sm font-semibold text-primary">
              {index}
            </span>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-primary">
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {section.eyebrow}
              </p>
              <h3 className="mt-0.5 text-base font-semibold">
                {section.title}
              </h3>
            </div>
          </div>
          <CollapsibleTrigger
            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={`${open ? "收起" : "展开"}${section.title}`}
          >
            <span className="hidden sm:inline">{open ? "收起" : "展开"}</span>
            {open ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <div className="ml-0 mt-4 border-l-2 border-primary/20 pl-4 sm:ml-12">
            <ul className="max-w-[75ch] space-y-3 text-[15px] leading-7 text-foreground/85">
              {section.items.map((item, itemIndex) => (
                <li key={itemIndex} className="flex gap-2">
                  {section.items.length > 1 && <span aria-hidden="true" className="mt-3 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70" />}
                  <AnalysisMarkdown className="flex-1">{item}</AnalysisMarkdown>
                </li>
              ))}
            </ul>
            {section.keywords?.length ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {section.keywords.map((keyword) => (
                  <span
                    key={keyword}
                    className="rounded-md bg-muted px-2.5 py-1 text-xs text-muted-foreground"
                  >
                    {keyword}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </CollapsibleContent>
      </article>
    </Collapsible>
  );
}

function InfoPill({
  icon: Icon,
  children,
}: {
  icon: typeof FileText;
  children: React.ReactNode;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-card/75 px-3 py-1.5 text-muted-foreground shadow-xs">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </span>
  );
}

function createSummarySections(
  analyses: PatentAnalysisData[],
  summary: PatentAnalysisSummaryData,
): SummarySection[] {
  const fields = uniqueNonEmpty(
    analyses.map((item) => item.result.technicalField),
  );
  const types = uniqueNonEmpty(
    analyses.map((item) => item.result.applicationType),
  );
  const sections: SummarySection[] = [
    {
      id: "analysis-collection-overview",
      eyebrow: "AI 专利集合概况",
      title: "专利集合概况",
      icon: FileText,
      items: [
        `本次共解析 ${analyses.length} 份专利文献。`,
        fields.length
          ? `涉及技术领域：${fields.map((field) => shortenText(field, 40)).join("；")}。`
          : "原文未明确披露统一的技术领域。",
        types.length
          ? `专利类型包括：${types.join("、")}。`
          : "原文未能判断专利类型。",
      ],
    },
  ];

  const add = (
    id: string,
    eyebrow: string,
    title: string,
    icon: typeof Sparkles,
    items: string[],
    keywords?: string[],
  ) => {
    const available = items.filter(Boolean);
    if (available.length)
      sections.push({ id, eyebrow, title, icon, items: available, keywords });
  };

  add(
    "analysis-similarities",
    "AI 相同点分析",
    "相同点分析",
    Sparkles,
    uniqueNonEmpty([
      ...summary.commonTechnicalProblems,
      ...summary.commonTechnicalSolutions,
      ...summary.technicalEffects,
    ]),
  );
  add(
    "analysis-differences",
    "AI 不同点分析",
    "不同点分析",
    Target,
    summary.differences,
  );
  add(
    "analysis-conclusion",
    "AI 综合评判",
    "综合评判",
    Lightbulb,
    summary.overview ? [summary.overview] : [],
  );
  return sections;
}

function uniqueNonEmpty(items: string[]) {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

function shortenText(value: string, maximum: number) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maximum) return normalized;
  const sentenceEnd = normalized.slice(0, maximum).search(/[。！？；]/);
  if (sentenceEnd >= Math.floor(maximum * 0.55))
    return normalized.slice(0, sentenceEnd + 1);
  return `${normalized.slice(0, maximum)}…`;
}
