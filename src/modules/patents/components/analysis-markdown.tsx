import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/shared/utils";

const components: Components = {
  // 解析正文位于报告章节内，避免模型标题覆盖页面本身的标题层级。
  h1: ({ children }) => <h4 className="text-lg font-semibold text-foreground">{children}</h4>,
  h2: ({ children }) => <h5 className="text-base font-semibold text-foreground">{children}</h5>,
  h3: ({ children }) => <h6 className="font-semibold text-foreground">{children}</h6>,
  p: ({ children }) => <p className="whitespace-pre-wrap">{children}</p>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5 marker:text-primary">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="list-decimal space-y-1 pl-6">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="border-l-2 border-primary/30 pl-3 text-muted-foreground">{children}</blockquote>,
  pre: ({ children }) => <pre className="max-w-full overflow-x-auto rounded-lg bg-muted p-3 text-sm">{children}</pre>,
  table: ({ children }) => (
    <div role="region" aria-label="专利解析表格" tabIndex={0}
      className="max-w-full overflow-x-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-ring">
      <table className="w-full border-collapse text-left text-sm leading-6">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th scope="col" style={style} className="min-w-28 border-b bg-muted/70 px-3 py-2 align-top font-semibold text-foreground [&:not(:last-child)]:border-r">{children}</th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="min-w-28 border-t px-3 py-2 align-top [&:not(:last-child)]:border-r">{children}</td>
  ),
  // 模型输出仅用作文字，不渲染可访问的外链或发起图片请求。
  a: ({ children }) => <>{children}</>,
  img: ({ alt }) => <>{alt}</>,
};

export const AnalysisMarkdown = memo(function AnalysisMarkdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <div className={cn(
      "min-w-0 space-y-3 [overflow-wrap:anywhere] [&_strong]:font-semibold [&_strong]:text-foreground",
      "[&_h4]:font-semibold [&_h5]:font-semibold [&_h6]:font-semibold",
      className,
    )}>
      <ReactMarkdown
        skipHtml
        urlTransform={() => undefined}
        components={components}
        remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
});
