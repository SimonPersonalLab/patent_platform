import { getStructuredModelConfig } from "@/infrastructure/ai/task-model-config";
import { createStructuredModel } from "@/infrastructure/ai/task-model";
import { auxiliaryModelTimeoutMs, modelTimeout } from "@/infrastructure/ai/runtime-config";
import { z } from "zod";
import { compatibleStructuredOutput, deepSeekJsonModelKwargs } from "@/infrastructure/ai/structured-output";
import { preparationCall, featureStageTimeoutMs, type FeaturePreparationStage } from "@/modules/patent-search/server/preparation-budget";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { recordProcessSnapshot } from "@/infrastructure/observability/process-trace";
import { extractionFingerprint } from "./services/disclosure-feature-extraction/extraction-stability";

export function featureSearchJson<T>(prompt: string, schema: z.ZodType<T>, stage?: FeaturePreparationStage | "topic"): Promise<T> {
  const timeout = stage === "topic" ? auxiliaryModelTimeoutMs()
    : stage ? featureStageTimeoutMs(stage) : modelTimeout("AI_TEXT_TIMEOUT_MS", 60000, 300000);
  const configuration = getStructuredModelConfig();
  const { model: modelName, baseURL, scope } = configuration;
  const modelKwargs = deepSeekJsonModelKwargs(configuration);
  // 给定资料的结构化提取默认不额外思考；显式用户配置由共用传输层优先处理。
  const qwenThinkingMode = "disabled" as const;
  const configHash = extractionFingerprint({ modelName, baseURL, scope, modelKwargs, temperature: 0,
    qwenThinkingDefault: qwenThinkingMode, qwenThinkingPreference: process.env.QWEN_THINKING_MODE || "auto",
    qwenThinkingParameter: process.env.QWEN_THINKING_PARAMETER || "auto",
    structuredOutput: (scope === "vision" ? process.env.AI_VISION_STRUCTURED_OUTPUT_MODE : process.env.AI_STRUCTURED_OUTPUT_MODE) || "auto", timeout, maxRetries: 0 });
  const inputHash = extractionFingerprint({ prompt, schema: toJsonSchema(schema) });
  recordProcessSnapshot("report.feature_model.request", { inputHash, configHash, inputCharacters: prompt.length, timeoutMs: timeout });
  return preparationCall<T>(async signal => {
    const result = schema.parse(await compatibleStructuredOutput(createStructuredModel({ temperature: 0, timeout, maxRetries: 0, qwenThinkingMode }), schema).invoke(prompt, { signal }));
    recordProcessSnapshot("report.feature_model.response", { inputHash, configHash, outputHash: extractionFingerprint(result) });
    return result;
  }, timeout).catch(error => {
    if (stage && error instanceof Error) {
      Object.assign(error, { preparationStage: stage });
      if (/timeout|timed.?out|deadline/i.test(`${error.name} ${error.message}`)) {
        const scope = (error as Error & { deadlineScope?: string }).deadlineScope;
        const label = { topic: "检索主题概括", sections: "栏目识别", units: "技术单元识别", hierarchy: "一级特征构建", repair: "局部特征修复" }[stage];
        error.message = scope === "overall" ? `准备流程总预算已用尽，当前阶段：${label}；已完成阶段已保留，可重试续接。`
          : `${label}模型响应超时（单次上限${timeout / 1000}秒），已完成阶段已保留，可重试续接。`;
      }
    }
    throw error;
  });
}
