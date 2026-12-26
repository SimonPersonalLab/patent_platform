import { Button } from "@/shared/ui/button";
import type { DisclosureState, DisclosureTask } from "../../contracts";
import { imageDetectionFeedback } from "../../domain/image-detection-feedback";

function runningCheck(task?: DisclosureTask | null) {
  const action = task?.pending?.action;
  return task?.status === "running" &&
    action &&
    (action === "check-images" || action === "check-solution" || (action === "optimize-solution" && task.pending?.solutionScope !== "text"))
    ? task.pending
    : null;
}

export function FigureProgress({ task }: { task: DisclosureTask | null }) {
  const pending = runningCheck(task);
  if (!task?.state.images.length || !pending || pending.imageId) return null;
  const phases = Object.values(pending.imageProgress || {});
  const completed = phases.filter((phase) => phase !== "running").length;
  const failed = phases.filter((phase) => phase === "failed").length;
  const reused = phases.filter((phase) => phase === "reused").length;
  return (
    <div role="status" className="space-y-1 text-sm text-muted-foreground">
      <p>
        附图已处理 {completed} / {task.state.images.length} 张{reused ? `，复用 ${reused} 张` : ""}
        {failed ? `，失败 ${failed} 张` : ""}
      </p>
      <progress
        className="h-1.5 w-full accent-primary"
        aria-label="附图检测进度"
        value={completed}
        max={task.state.images.length}
      />
    </div>
  );
}

export function FigureCheck({
  image,
  task,
  checking,
  disabled,
  onCheck,
}: {
  task?: DisclosureTask;
  image: DisclosureState["images"][number];
  checking: boolean;
  disabled: boolean;
  onCheck: () => void;
}) {
  const batch = runningCheck(task);
  const phase = batch?.imageProgress?.[image.id];
  checking = phase ? phase === "running" : checking || batch?.imageId === image.id;
  const waiting = batch && !batch.imageId && !phase;
  const stats = image.checkStats;
  const failed = image.detection === "failed" || image.review?.status === "failed";
  const pending = image.detection === "pending";
  const notes = [
    ...new Set(
      [image.reason, image.review?.summary, ...(image.review?.issues ?? [])]
        .filter((note): note is string => Boolean(note?.trim()))
        .map((note) => imageDetectionFeedback(note)),
    ),
  ];
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className={failed ? "text-destructive" : "text-muted-foreground"}>
          {checking
            ? "正在检测图片及图文一致性…"
            : waiting
              ? "等待检测"
              : failed
                ? "图片检测未完成"
                : pending
                  ? "尚未检测图片"
                  : image.detection === "passed" && image.review?.status === "passed"
                    ? "图片检测通过"
                    : "图片需要复核"}
        </span>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onCheck}>
          {failed ? "重试此图" : pending ? "检测此图" : "重新检测此图"}
        </Button>
      </div>
      {!checking && !waiting && !pending && (notes.length > 0 || stats) && (
        <details open={failed || image.detection !== "passed" || image.review?.status !== "passed"}>
          <summary className="cursor-pointer text-xs text-muted-foreground">检测详情</summary>
      {stats && (
        <p className="text-xs text-muted-foreground">
          {phase === "reused" && "已复用上次结果 · "}耗时 {(stats.elapsedMs / 1000).toFixed(1)}{" "}
          秒，含排队 {(stats.queueMs / 1000).toFixed(1)} 秒
          {stats.retryReason &&
            ` · ${stats.retryReason}，${stats.attempts > 1 ? "已重试一次" : "未能重试"}`}
        </p>
      )}
      {notes.map((note) => (
          <p key={note} className="break-words text-muted-foreground">
            {note}
          </p>
        ))}
        </details>
      )}
    </div>
  );
}
