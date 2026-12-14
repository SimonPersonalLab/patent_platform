import { getVisionModelConfig } from "./vision-model-config";
import type { RequestModelConfig } from "./task-model-config";
import { ChatOpenAI } from "@langchain/openai";
import {
  getStructuredModelConfig,
  registerRequestModel,
  assertTaskModelConfigured,
  getTaskModelConfig,
  normalizeTaskModelConfig,
} from "./task-model-config";
import {
  compatibleModelFetch,
  deepSeekJsonModelKwargs,
} from "./structured-output";
import { modelTimeout } from "./runtime-config";

/** 在模型构造时确定模型名、地址、密钥；传输层不再负责换模型。 */
type Options = {
  temperature?: number;
  timeout?: number;
  maxRetries?: number;
  streaming?: boolean;
  maxTokens?: number;
  qwenThinkingMode?: "enabled" | "disabled";
};
function createConfiguredModel(
  config: RequestModelConfig,
  options: Options = {},
) {
  const { qwenThinkingMode, ...modelOptions } = options;
  config = normalizeTaskModelConfig({ ...config, ...(qwenThinkingMode ? { qwenThinkingMode } : {}) });
  const transport = compatibleModelFetch(undefined, config);
  const model = new ChatOpenAI({
    ...modelOptions,
    modelName: config.model,
    apiKey: config.apiKey,
    timeout:
      options.timeout ?? modelTimeout("AI_TEXT_TIMEOUT_MS", 120000, 300000),
    maxRetries: options.maxRetries ?? 0,
    modelKwargs: deepSeekJsonModelKwargs(config),
    configuration: {
      baseURL: config.baseURL,
      fetch: (input, init) => {
        assertTaskModelConfigured(config);
        return transport(input, init);
      },
    },
  });
  registerRequestModel(model, config);
  return model;
}

/** 默认使用文字服务；AI_STRUCTURED_MODEL_SOURCE=parser 时显式复用已验证的单篇解析服务和协议。 */
export const createStructuredModel = (options: Options = {}) =>
  createConfiguredModel(getStructuredModelConfig(), options);
/** 附件文字章节提取走文本服务，逐页图像识别仍走独立视觉服务。 */
export const createMaterialModel = (options: Options = {}) =>
  createConfiguredModel(getTaskModelConfig("material"), options);
export const createParserModel = (options: Options = {}) =>
  createConfiguredModel(getTaskModelConfig("parser"), options);
export const createVisionModel = (options: Options = {}) =>
  createConfiguredModel(
    { ...getVisionModelConfig(), scope: "vision" },
    options,
  );
