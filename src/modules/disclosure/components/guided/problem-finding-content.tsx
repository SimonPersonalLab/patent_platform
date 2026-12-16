import { readProblemFinding } from "@/modules/disclosure/domain/grounded-problems";

/** 解析问题检测的结构化条目；无法解析时回退为去前缀的纯文本。 */
export function ProblemFindingContent({ message }: { message: string }) {
  const finding = readProblemFinding(message);
  if (!finding)
    return (
      <>
        {message
          .replace(/^\d+\.\s*/, "")
          .replace(/^方案问题检测：/, "")
          .replace(/^合规风险待核查：/, "")}
      </>
    );
  return (
    <div className="space-y-2">
      <h4 className="font-semibold">{finding.type}</h4>
      <p>{finding.problem}</p>
      {finding.quote && (
        <blockquote aria-label="相关原文" className="border-l-2 pl-3 text-muted-foreground">
          “{finding.quote}”
        </blockquote>
      )}
      {finding.suggestion && (
        <p><strong className="mr-2 font-medium text-primary">修改建议</strong>{finding.suggestion}</p>
      )}
    </div>
  );
}

/** 检测结果需留在编辑区，方便对照原文逐项核查。 */
export function SolutionFindings({ issues, stale }: { issues: string[]; stale: boolean }) {
  if (!issues.length && !stale) return null;
  return (
    <section className="rounded-xl border bg-card px-4 sm:px-5" aria-label="方案问题检测">
      {stale && <p className="pt-4 text-sm font-medium text-destructive" role="status">技术方案已修改，请重新检测后再核对结果。</p>}
      {issues.length > 0 && (
        <details open>
          <summary className="cursor-pointer py-4 text-sm font-semibold">
            方案问题检测（{issues.length}）
            <span className="ml-2 font-normal text-muted-foreground">提示仅供参考</span>
          </summary>
          <ol className="max-h-[min(26rem,55dvh)] list-decimal divide-y overflow-y-auto overscroll-contain border-t pl-5 pr-2 text-sm leading-6 [overflow-wrap:anywhere]">
            {issues.map(message => (
              <li key={message} className="py-4 pl-1 marker:font-semibold marker:text-primary">
                <ProblemFindingContent message={message} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
