// 业务单元测试替换 SDK 时，继续使用生产代码的角色配置，避免工厂模块缓存旧测试队列。
module.exports = function taskModelMock(sdk, env = process.env, visionOverride) {
  const { getTaskModelConfig, registerRequestModel } = require("../../src/infrastructure/ai/task-model-config.ts");
  const { getVisionModelConfig } = require("../../src/infrastructure/ai/vision-model-config.ts");
  const create = (role, options = {}) => {
    const { qwenThinkingMode, ...sdkOptions } = options;
    const base = role === "vision" ? { ...(visionOverride ? visionOverride() : getVisionModelConfig(env)), scope: "vision" } : getTaskModelConfig(role, env);
    const config = { ...base, ...(qwenThinkingMode ? { qwenThinkingMode } : {}) };
    const model = new sdk.ChatOpenAI({ ...sdkOptions, modelName: config.model, apiKey: config.apiKey, openAIApiKey: config.apiKey, configuration: { baseURL: config.baseURL } });
    registerRequestModel(model, config);
    return model;
  };
  return { createParserModel: options => create("parser", options), createMaterialModel: options => create("material", options), createStructuredModel: options => create("structured", options), createVisionModel: options => create("vision", options) };
};
