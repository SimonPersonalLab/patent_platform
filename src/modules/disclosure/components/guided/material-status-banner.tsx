import { AlertMessage } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { sectionLabels, type MaterialTarget } from "../../contracts";

export type MaterialProgress = {
  status: string;
  error?: string | null;
  progress?: {
    phase: string;
    completed?: number;
    total?: number;
    operationId?: string;
    targets?: MaterialTarget[];
    summary?: string;
  };
} | null;

/** 附件提取进度与重试/取消入口；仅负责展示，操作由调用方提供。 */
export function MaterialStatusBanner({
  step,
  progress,
  pending,
  working,
  editingBlocked,
  onRetry,
  onCancel,
}: {
  step: number;
  progress: MaterialProgress;
  pending: boolean;
  working: boolean;
  editingBlocked: boolean;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const pageSuffix = progress?.progress?.total
    ? `（${progress.progress.completed || 0}/${progress.progress.total}页）`
    : "";
  const targets = progress?.progress?.targets;
  const labels = targets?.map(target => target === "images" ? "文档附图" : sectionLabels[target]);
  return (
    <>
      {step < 4 && progress?.status === "done" && (
        <AlertMessage tone="success">
          附件提取已完成。{targets
            ? progress.progress?.summary || "请核对所选内容，未提取到的字段已保留原文。"
            : "请核对提取内容，手动填写的内容已保留。"}
        </AlertMessage>
      )}
      {progress && (pending || progress.status === "failed") && (
        <AlertMessage inline tone={progress.status === "failed" ? "error" : "info"} loading={progress.status !== "failed"}>
          {progress.status === "failed" ? (
            <>
              <p>
                附件提取未完成。{progress.error || "暂时无法读取附件，请重试。"}
                {labels ? `已保留原文。重试范围为${labels.join("、")}。` : " 已提取的内容和手动填写的内容均已保留。"}
              </p>
              <Button variant="outline" size="sm" disabled={working} onClick={onRetry}>
                {labels ? "重试所选内容" : "重试后续提取"}
              </Button>
            </>
          ) : labels ? (
            <p>
              {progress.progress?.phase === "upload" ? "正在上传材料，准备提取" : "正在提取"}
              {labels.join("、")}{pageSuffix}。
              {targets?.some(target => target !== "images") && "所选字段提取完成后可编辑。"}
            </p>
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
          {step > 0 && pending && progress.progress?.operationId && (
            <Button variant="outline" size="sm" onClick={onCancel}>
              取消提取
            </Button>
          )}
        </AlertMessage>
      )}
    </>
  );
}
