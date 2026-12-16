import { Button } from "@/shared/ui/button";
import type { DisclosureState } from "../../contracts";
import { imageDetectionFeedback } from "../../domain/image-detection-feedback";

export function FigureCheck({ image, checking, disabled, onCheck }: {
  image: DisclosureState["images"][number];
  checking: boolean;
  disabled: boolean;
  onCheck: () => void;
}) {
  const failed = image.detection === "failed" || image.review?.status === "failed";
  const pending = image.detection === "pending";
  const notes = [...new Set([image.reason, image.review?.summary, ...(image.review?.issues ?? [])]
    .filter((note): note is string => Boolean(note?.trim()))
    .map(note => imageDetectionFeedback(note)))];
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className={failed ? "text-destructive" : "text-muted-foreground"}>
          {checking ? "正在检测图片及图文一致性…" : failed ? "图片检测未完成" : pending ? "尚未检测图片"
            : image.detection === "passed" && image.review?.status === "passed" ? "图片检测通过" : "图片需要复核"}
        </span>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onCheck}>
          {failed ? "重试此图" : pending ? "检测此图" : "重新检测此图"}
        </Button>
      </div>
      {!checking && !pending && notes.map(note => (
        <p key={note} className="break-words text-muted-foreground">{note}</p>
      ))}
    </div>
  );
}
