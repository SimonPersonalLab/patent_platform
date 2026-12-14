import { modelTimeout } from "@/infrastructure/ai/runtime-config";
import { operationSignal } from "@/infrastructure/operations/cancellation";
import { AsyncLocalStorage } from "node:async_hooks";
import { withModelDeadline } from "@/modules/disclosure/server/model-deadline";
import { getStructuredModelConfig } from "@/infrastructure/ai/task-model-config";
import { slowModelProfile } from "@/infrastructure/ai/runtime-config";
import {
  isDeepSeekConfigured,
  usesPromptJson,
} from "@/infrastructure/ai/structured-output";

const budgets = new AsyncLocalStorage<AbortSignal>();

const configuredTimeout = modelTimeout;

export type FeaturePreparationStage = "sections" | "units" | "hierarchy" | "repair";
function slowReportPreparation() {
  return slowModelProfile() || isDeepSeekConfigured(getStructuredModelConfig());
}
export function featureStageTimeoutMs(stage: FeaturePreparationStage) {
  const config = { sections: ["REPORT_SECTIONS_TIMEOUT_MS", 45000], units: ["REPORT_UNITS_TIMEOUT_MS", 90000],
    hierarchy: ["REPORT_HIERARCHY_TIMEOUT_MS", 120000], repair: ["REPORT_REPAIR_TIMEOUT_MS", 45000] } as const;
  return configuredTimeout(config[stage][0], slowReportPreparation() ? 300000 : config[stage][1], 300000);
}
export const reportPreparationTimeoutMs = () => configuredTimeout("REPORT_PREPARATION_TIMEOUT_MS", slowReportPreparation() ? 1800000 : 360000, 1800000);

function isSlowJsonProfile() {
  return isDeepSeekConfigured() && usesPromptJson();
}

/** DeepSeek 普通文本模式允许较慢的推理完成，其他部署维持原有时限。 */
export function keywordExtractionTimeoutMs() {
  return configuredTimeout(
    "SEARCH_KEYWORD_TIMEOUT_MS",
    isSlowJsonProfile() ? 60000 : 20000,
    180000,
  );
}

export function preparationTimeoutMs() {
  return configuredTimeout(
    "SEARCH_PREPARATION_TIMEOUT_MS",
    isSlowJsonProfile() ? 180000 : 90000,
    1800000,
  );
}

/** 一个请求内的栏目、关键词、分类号和分组共享截止时间，子任务不能重置预算。 */
export function withPreparationBudget<T>(
  action: () => Promise<T>,
  milliseconds = preparationTimeoutMs(),
): Promise<T> {
  if (budgets.getStore()) return action();
  return budgets.run(AbortSignal.timeout(milliseconds), action);
}

/** 排队共享整体预算和取消信号，不提前启动单次模型响应计时。 */
export function preparationSignal(): AbortSignal {
  return AbortSignal.any([budgets.getStore() || AbortSignal.timeout(preparationTimeoutMs()), operationSignal()].filter((signal): signal is AbortSignal => !!signal));
}

export function preparationCall<T>(
  action: (signal: AbortSignal) => Promise<T>,
  milliseconds: number,
): Promise<T> {
  return withModelDeadline(
    action,
    preparationSignal(),
    milliseconds,
  );
}
