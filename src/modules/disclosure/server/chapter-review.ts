import { disclosureActionTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import type { ChapterReview, DisclosureState } from "../contracts";
import { detectionFailureReason } from "../domain/detection-failure";
import { currentChapterReview } from "../domain/solution-findings";
import { reviewBatches, TableCoverageError } from "../domain/table-evidence";
import { getUserTechnicalSolution, inspectSolutionInput, technicalSolutionReminder } from "../domain/technical-solution-policy";
import { assessSolutionCompleteness } from "./services/problem-detection/service";

/** 只使用可追溯的方案。一次操作最多评估一版正文，两章和各自的复核共享结果。 */
export async function reviewForChapters(
  original: string,
  state?: DisclosureState,
  action = "generate-benefits",
): Promise<ChapterReview> {
  const input = inspectSolutionInput(original);
  if (!input.ready) return {
    error: original.trim() ? input.message : "材料中未找到核心技术方案。" + technicalSolutionReminder,
    retryable: false,
  };
  const cached = state && currentChapterReview(state);
  if (cached && "completeness" in cached) return cached;
  try {
    // 与主动检测相同，首批附表辅助评估完整正文。为后续撰写及事实核验留出时间。
    const table = state && reviewBatches(state, ["technicalSolution"])[0]?.technicalSolution;
    const body = state?.sections.technicalSolution || original;
    const deadline = Date.now() + Math.floor(disclosureActionTimeoutMs(action) / 2);
    const completeness = await assessSolutionCompleteness(table ? body + "\n" + table : body, deadline);
    return { completeness };
  } catch (error) {
    assertOperationActive();
    recordProcessError("disclosure.chapter_review", error);
    const reason = error instanceof TableCoverageError ? error.message : detectionFailureReason(error);
    return { error: `核心技术方案完整度评估未完成，${reason}。原稿已保留，请重试。` };
  }
}

export function reviewChapterState(state: DisclosureState, action: string) {
  return reviewForChapters(getUserTechnicalSolution(state), state, action);
}
