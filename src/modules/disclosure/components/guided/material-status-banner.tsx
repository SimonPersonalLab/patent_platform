import { AlertMessage } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";

export type MaterialProgress = {
  status: string;
  error?: string | null;
  progress?: {
    phase: string;
    completed?: number;
    total?: number;
    operationId?: string;
  };
} | null;

/** 附件提取进度与重试/取消入口；仅负责展示，操作由调用方提供。 */
export function MaterialStatusBanner({
  step,
  progress,
  pending,
  working,
  editingBlocked,
  onReextract,
  onRetry,
  onCancel,
}: {
  step: number;
  progress: MaterialProgress;
  pending: boolean;
  working: boolean;
  editingBlocked: boolean;
  onReextract: () => void;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const pageSuffix = progress?.progress?.total
    ? `（${progress.progress.completed || 0}/${progress.progress.total}页）`
    : "";
  return (
    <>
      {step < 4 && progress?.status === "done" && (
        <AlertMessage tone="success">
          <p>附件提取已结束。如有遗漏，可重新读取原附件；已手动填写的内容会保留。</p>
          <Button variant="outline" size="sm" disabled={!!working} onClick={onReextract}>
            重新提取附件
          </Button>
        </AlertMessage>
      )}
      {progress && (pending || progress.status === "failed") && (
        <AlertMessage tone={progress.status === "failed" ? "error" : "info"} loading={progress.status !== "failed"}>
          {progress.status === "failed" ? (
            <>
              <p>后续材料提取未完成：{progress.error} 已提取的内容和您的填写均已保留。</p>
              <Button variant="outline" size="sm" onClick={onRetry}>
                重试后续提取
              </Button>
            </>
          ) : (
            <p>
              {progress.progress?.phase === "visual"
                ? `正文已保存，正在补充图片及扫描页识别${pageSuffix}。`
                : progress.progress?.phase === "scan"
                  ? `正在识别扫描页和图表${pageSuffix}。`
                  : "正在后台读取正文并提取各章节。"}
              {editingBlocked
                ? step === 4 ? "提取完成后可生成文档。" : "本步骤待提取完成后可编辑。"
                : "可继续编辑本步骤。"}
            </p>
          )}
          {pending && progress.progress?.operationId && (
            <Button variant="outline" size="sm" onClick={onCancel}>
              取消提取
            </Button>
          )}
        </AlertMessage>
      )}
    </>
  );
}
