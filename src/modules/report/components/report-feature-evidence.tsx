export function ReportFeatureEvidence({ label, citations = [] }: {
  label: string;
  citations?: Array<{ quote: string }>;
}) {
  const quotes = [...new Set(citations.map(item => item.quote.trim()).filter(Boolean))];
  return <details className="rounded-xl border border-border/60 bg-muted/25 p-4 text-sm leading-relaxed">
    <summary className="cursor-pointer font-medium">原文依据<span className="sr-only">：{label}，展开或收起</span></summary>
    <div className="mt-3 space-y-3" aria-label={`${label} 引用原文`}>
      {quotes.length ? quotes.map((quote, index) => <blockquote key={index} className="whitespace-pre-wrap break-words border-s-2 border-primary/20 ps-3 leading-7">{quote}</blockquote>)
        : <p className="text-muted-foreground">暂无引用原文</p>}
    </div>
  </details>;
}
