import { readProblemFinding } from "@/modules/disclosure/domain/grounded-problems";
import type { SolutionCompleteness } from "@/modules/disclosure/contracts";

const levelLabels = { vague: "需补充具体做法", partial: "部分完整", complete: "基本完整" };

export function SolutionAssessment({ assessment }: { assessment: SolutionCompleteness }) {
  const questions = [...new Set(assessment.missingItems)];
  return (
    <section aria-label="方案完整度" className="space-y-2 border-b pb-4 text-sm leading-6 [overflow-wrap:anywhere]">
      <h3 className="flex flex-wrap items-baseline gap-x-2 font-semibold">
        方案完整度
        <span className={assessment.level === "complete" ? "text-primary" : "text-amber-800 dark:text-amber-300"}>
          {levelLabels[assessment.level]}
        </span>
      </h3>
      <p>{assessment.reason}</p>
      {!!questions.length && <>
        <h4 className="font-medium">建议补充</h4>
        <ul className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
          {questions.map(question => <li key={question}>{question}</li>)}
        </ul>
      </>}
      {assessment.level === "vague" && <p className="text-muted-foreground">请补充具体做法后再优化，原文已保留。</p>}
    </section>
  );
}

/** 解析问题检测的结构化条目；无法解析时回退为去前缀的纯文本。 */
export function ProblemFindingContent({ message, onLocate }: { message: string; onLocate?: (quote: string) => void }) {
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
          {onLocate && <button type="button" onClick={() => onLocate(finding.quote!)} className="ms-2 text-xs text-primary hover:underline">定位原文</button>}
        </blockquote>
      )}
      {finding.suggestion && (
        <p><strong className="mr-2 font-medium text-primary">修改建议</strong>{finding.suggestion}</p>
      )}
    </div>
  );
}

/** 检测结果需留在编辑区，方便对照原文逐项核查。 */
export function SolutionFindings({ issues, stale, onLocate }: { issues: string[]; stale: boolean; onLocate?: (quote: string) => void }) {
  if (!issues.length && !stale) return null;
  return (
    <section className="min-w-0" aria-label="方案问题检测">
      {stale && <p className="pt-4 text-sm font-medium text-destructive" role="status">技术方案已修改，{issues.length ? "以下为上次检测结果。" : "可重新进行问题检测与优化。"}</p>}
      {issues.length > 0 && (
        <details open>
          <summary className="cursor-pointer py-4 text-sm font-semibold">
            方案问题检测（{issues.length}）
            <span className="ml-2 font-normal text-muted-foreground">提示仅供参考</span>
          </summary>
          <ol className="list-decimal divide-y border-t pl-5 text-sm leading-6 [overflow-wrap:anywhere]">
            {issues.map(message => (
              <li key={message} className="py-4 pl-1 marker:font-semibold marker:text-primary">
                <ProblemFindingContent message={message} onLocate={onLocate} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
