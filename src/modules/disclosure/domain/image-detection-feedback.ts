/** 模型说明与历史检测记录在展示前使用同一规则，避免展示内部判定字段。 */
export function imageDetectionFeedback(
  text: string | undefined,
  fallback = "请复核附图类型和清晰度，并核对图注与正文。流程图允许彩色，工程结构图请使用白底黑色线条。",
): string {
  if (!text?.trim()) return fallback;
  return /imageType|isWhiteBackground|isBlackLines|isLineDrawing|reviewRequested|truncated|detectedLabels|technicalSolution|system.?prompt|SystemMessage|\b(?:true|false)\b|系统提示词|内部提示词|返回严格\s*JSON/i.test(
    text,
  )
    ? fallback
    : text;
}

export function imageFormatFeedback(result: {
  imageType?: "flowchart" | "engineering" | "unknown";
  isWhiteBackground: boolean;
  isBlackLines: boolean;
  isLineDrawing: boolean;
}): string {
  if (result.imageType === "unknown")
    return "暂无法确认图片类型，请人工复核图片是否清晰以及属于流程图还是工程结构图。";
  if (result.imageType === "flowchart")
    return result.isLineDrawing
      ? "流程图格式检测通过，可保留色彩。"
      : "流程图的文字、节点或连线不够清晰，请调整后重新检测；流程图允许使用色彩。";
  const issues = [];
  if (!result.isWhiteBackground) issues.push("请将背景改为白色。");
  if (!result.isBlackLines) issues.push("请将彩色或灰色线条改为黑色。");
  if (!result.isLineDrawing)
    issues.push("请使用清晰的黑白线条示意图，避免照片、渐变和阴影。");
  return issues.join("") || "附图格式检测通过。";
}
