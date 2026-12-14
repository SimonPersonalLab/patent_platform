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
    <>
      <span className="block">
        <strong>{finding.type}：</strong>
        {finding.problem}
      </span>
      {finding.suggestion && (
        <span className="mt-1 block">
          <strong>如何修改：</strong>
          {finding.suggestion}
        </span>
      )}
      {finding.quote && (
        <span className="mt-1 block text-muted-foreground">
          相关原文：“{finding.quote}”
        </span>
      )}
    </>
  );
}
