import type { DisclosureState } from "../contracts";
import { formatProblemFinding } from "./grounded-problems";
import { reflowDisclosureProse } from "./prose-layout";

export function isSolutionFinding(issue: DisclosureState["issues"][number]) {
  return issue.section === "technicalSolution" && issue.message.startsWith("方案问题检测：");
}

/** 早期版本仅将方案检测结果存放在公共问题列表中。 */
export function savedSolutionIssues(state: DisclosureState) {
  return state.problemDetection?.issues ?? state.issues.filter(isSolutionFinding);
}

export function solutionTableIds(state: DisclosureState) {
  return (state.tablePlacements ?? [])
    .filter(item => item.section === "technicalSolution")
    .map(item => item.tableId);
}

export function solutionDetectionStale(state: DisclosureState, text = state.sections.technicalSolution) {
  const previous = state.problemDetection;
  if (!previous) return false;
  const oldText = previous.sections.technicalSolution;
  if (oldText !== text && reflowDisclosureProse(oldText).text !== reflowDisclosureProse(text).text) return true;
  if (!previous.tableIds) return false;
  const tables = solutionTableIds(state);
  return previous.tableIds.length !== tables.length || previous.tableIds.some((id, index) => id !== tables[index]);
}

/** 附图是否满足上次检测的要求，随当前图片变化，独立于正文检测清单。 */
export function requiredFigureIssues(state: DisclosureState, text = state.sections.technicalSolution) {
  const issues: DisclosureState["issues"] = [];
  if (!state.problemDetection?.figureRequirements?.length || solutionDetectionStale(state, text)) return issues;
  const images = state.images.filter(image => image.section !== "techBackground");
  for (const { type, quote } of state.problemDetection.figureRequirements ?? []) {
    if (images.some(image => image.imageType === type && image.detection === "passed")) continue;
    const kind = type === "engineering" ? "工程结构图" : "流程图";
    const name = type === "engineering" ? "白底黑线的工程结构图" : "清晰的流程图";
    const details = type === "engineering" ? "标注关键部件及装配或连接关系" : "标明主要步骤、分支条件或数据流向";
    const unclassified = images.some(image => !image.imageType || image.imageType === "unknown");
    const matchingType = images.some(image => image.imageType === type);
    const gap = !images.length ? "当前未上传附图"
      : unclassified ? `已有附图中尚未确认有合格的${kind}，请完成图片检测或核对图形类型`
      : matchingType ? `已有${kind}未通过格式检测`
      : `已上传的附图缺少${kind}`;
    issues.push({
      section: "technicalSolution",
      severity: "warning",
      message: formatProblemFinding({
        type: unclassified ? "附图待核查" : matchingType ? "附图格式" : "附图缺失",
        problem: `${gap}。`,
        suggestion: `请补充或确认${name}，${details}。`,
        quote,
      }),
    });
  }
  return issues;
}
