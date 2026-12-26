import { AlertMessage } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  sectionLabels,
  type DisclosureTask,
  type SectionKey,
} from "@/modules/disclosure/contracts";
import { findDisclosureSuggestion, isTableReferencePatch } from "../../domain/chapter-policy";
import { DisclosureOptimizationBasis } from "../disclosure-optimization-basis";
import { RevisionContent } from "./revision-content";

export type ChapterOptimizationFeedback = {
  taskId: string;
  section: SectionKey;
  original: string;
  message: string;
};

/** 章节优化建议；无建议时展示最近一次未完成的原因。 */
export function ChapterSuggestion({
  task,
  section,
  currentText,
  feedback,
  disabled,
  dirty,
  onAccept,
  onDismiss,
}: {
  task: DisclosureTask | null;
  section: SectionKey;
  currentText: string;
  feedback: ChapterOptimizationFeedback | null;
  disabled: boolean;
  dirty: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const patch = task && findDisclosureSuggestion(task.state, section);
  if (!patch) {
    if (
      feedback?.taskId !== task?.id ||
      feedback?.section !== section ||
      feedback.original !== currentText
    )
      return null;
    return (
      <AlertMessage className="whitespace-pre-wrap">{feedback.message}</AlertMessage>
    );
  }
  return (
    <section
      className="space-y-3"
      aria-label={`${sectionLabels[section]}优化建议`}
    >
      {patch.needsReview && <AlertMessage tone="warning">相关内容已修改，请核对后再采用这份建议。</AlertMessage>}
      <p className="text-sm text-muted-foreground">
        {currentText.trim() ? "确认后将用以下内容替换原文。" : "请核对初稿，采用后才会填入正文。"}
      </p>
      <p className="whitespace-pre-wrap break-words text-sm leading-7">
        {patch.content}
      </p>
      {(currentText.trim() || !!patch.optimizationBasis?.length) && (
        <details className="text-sm">
          <summary className="cursor-pointer">查看优化依据</summary>
          <DisclosureOptimizationBasis basis={patch.optimizationBasis} before={currentText} after={patch.content} />
        </details>
      )}
      {!!patch.optimizationReviewNotes?.length && (
        <div className="space-y-2 border-t pt-3 text-sm">
          <h4 className="font-medium">优化稿仍可完善</h4>
          <ul className="list-disc space-y-2 ps-5">
            {patch.optimizationReviewNotes.map(({ quote, reason }, index) => (
              <li key={index} className="break-words">
                <p>{reason}</p>
                <p className="text-muted-foreground">优化稿「{quote}」</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {currentText.trim() && <details className="text-sm">
        <summary className="cursor-pointer">查看修改对照</summary>
        <p className="mt-2 text-muted-foreground">
          绿色为新增，红色删除线为删除。
        </p>
        <div
          className="mt-2 whitespace-pre-wrap break-words leading-7"
          aria-label={`${sectionLabels[section]}优化修改对照`}
        >
          <RevisionContent before={currentText} after={patch.content} />
        </div>
      </details>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled || dirty} onClick={onAccept}>
          {currentText.trim() ? "确认并替换原文" : "采用初稿"}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled || dirty} onClick={onDismiss}>忽略建议</Button>
      </div>
    </section>
  );
}

/** 技术方案语言优化建议。 */
export function SolutionSuggestion({
  suggestion,
  currentText,
  disabled,
  dirty,
  onAccept,
  onDismiss,
}: {
  suggestion: DisclosureTask["state"]["suggestions"][number] | undefined;
  currentText: string;
  disabled: boolean;
  dirty: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  if (!suggestion || isTableReferencePatch(suggestion)) return null;
  return (
    <section
      className="space-y-3"
      aria-label="语言优化建议"
    >
      <h3 className="text-sm font-medium">语言优化建议</h3>
      {suggestion.needsReview && <AlertMessage tone="warning">相关内容已修改，请核对后再采用这份建议。</AlertMessage>}
      <p className="text-sm text-muted-foreground">
        AI 优化内容仅供参考。确认后替换原文，可通过修订模式查看变化。
      </p>
      <p className="whitespace-pre-wrap break-words text-sm leading-7">
        {suggestion.content}
      </p>
      <details className="text-sm">
        <summary className="cursor-pointer">查看优化依据</summary>
        <DisclosureOptimizationBasis basis={suggestion.optimizationBasis} before={currentText} after={suggestion.content} />
      </details>
      <details className="text-sm">
        <summary className="cursor-pointer">查看修改对照</summary>
        <div className="mt-2 whitespace-pre-wrap break-words leading-7">
          <RevisionContent before={currentText} after={suggestion.content} />
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={disabled || dirty} onClick={onAccept}>
          {currentText.trim() ? "确认并替换原文" : "采用初稿"}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled || dirty} onClick={onDismiss}>忽略建议</Button>
      </div>
    </section>
  );
}
