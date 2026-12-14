import { z } from "zod";

export const imageFormatSchema = z.object({
  imageType: z.enum(["flowchart", "engineering", "unknown"]).optional(),
  isWhiteBackground: z.boolean(),
  isBlackLines: z.boolean(),
  // 清晰的线条示意图；流程图可以使用彩色节点、连线或背景。
  isLineDrawing: z.boolean(),
  reason: z.string().min(1).max(2000),
});
export type ImageFormat = z.infer<typeof imageFormatSchema>;

export function passesImageFormat(result: Omit<ImageFormat, "reason">) {
  if (result.imageType === "unknown") return false;
  if (result.imageType === "flowchart") return result.isLineDrawing;
  // 未提供类型的旧接口结果沿用原校验，不能仅凭图注猜测为流程图后放行。
  return (
    result.isWhiteBackground && result.isBlackLines && result.isLineDrawing
  );
}
