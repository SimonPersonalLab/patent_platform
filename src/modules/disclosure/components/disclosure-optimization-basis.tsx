import type { OptimizationBasis } from "../contracts";
import { solutionRevisions } from "../domain/solution-revisions";

function summarizeChange(before: string, after: string) {
  const changes = solutionRevisions(before, after);
  const firstChange = changes.findIndex(part => part.kind !== "unchanged");
  if (firstChange < 0) return;
  const prefix = changes.slice(0, firstChange).map(part => part.text).join("");
  const original = before.slice(Math.max(0, prefix.length - 24), prefix.length + 60).trim();
  const revised = after.slice(Math.max(0, prefix.length - 24), prefix.length + 60).trim();
  const wording = (text: string) => text.replace(/[\s，。；、：！？]/gu, "");
  let reason = "调整原文的表达或组织方式，便于阅读。";
  if (wording(before) === wording(after)) {
    reason = "整理段落和断句，使相邻内容更容易区分。";
  } else if (wording(before).replace(/进行(?=采集|检测|计算|比较|判断|调节|控制|处理|存储|识别|传输)/g, "") === wording(after)) {
    reason = "删去动作前多余的「进行」，让执行动作更直接。";
  } else if (/(?:因此|因而|所以|然而|但是|然后|随后|此外|另外|与此同时|在此之后|在此之前|在此期间)/.test(original + revised)) {
    reason = "整理衔接用语，使前后句的关系更容易读清。";
  }
  return { original, revised, reason };
}

export function DisclosureOptimizationBasis({
  basis,
  before,
  after,
}: {
  basis?: readonly OptimizationBasis[];
  before: string;
  after: string;
}) {
  const summary = basis?.length ? undefined : summarizeChange(before, after);
  if (!basis?.length && !summary) return null;
  return (
    <div className="space-y-2 border-t pt-3 text-sm">
      <h4 className="font-medium">优化依据</h4>
      {basis?.length ? (
        <ul className="list-disc space-y-3 ps-5">
          {basis.map(item => (
            <li key={JSON.stringify([item.source, item.quote, item.revisedQuote])} className="space-y-1">
              <p>{item.reason}</p>
              <p className="whitespace-pre-wrap break-words text-muted-foreground">
                {item.source === "draft" ? "原稿" : "技术方案"}「{item.quote}」
              </p>
              <p className="whitespace-pre-wrap break-words text-muted-foreground">建议「{item.revisedQuote}」</p>
            </li>
          ))}
        </ul>
      ) : summary && (
        <>
          <p>{summary.reason}</p>
          {summary.original && <p className="whitespace-pre-wrap break-words text-muted-foreground">原稿片段「{summary.original}」</p>}
          {summary.revised && <p className="whitespace-pre-wrap break-words text-muted-foreground">建议片段「{summary.revised}」</p>}
        </>
      )}
    </div>
  );
}
