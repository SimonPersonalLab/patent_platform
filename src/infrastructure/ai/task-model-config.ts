export type RequestModelConfig = {
  model?: string;
  apiKey: string;
  baseURL?: string;
  scope: "text" | "vision";
  /** 仅作任务默认值；显式 QWEN_THINKING_MODE 配置优先。 */
  qwenThinkingMode?: "enabled" | "disabled";
};
const configurations = new WeakMap<object, RequestModelConfig>();
export const TASK_MODEL_ROUTING_VERSION = "2026-12-01-explicit-structured-source";
/** 测试工具同时接受基础地址和完整聊天地址，SDK需要基础地址。保留网关前缀，不猜测或追加 /v1。 */
export function normalizeTaskModelConfig(config: RequestModelConfig): RequestModelConfig {
  const baseURL = config.baseURL?.trim().replace(/\/+$/, "").replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
  return { ...config, model: config.model?.trim(), baseURL };
}
export function getTaskModelConfig(
  role: "structured" | "agent" | "material" | "parser",
  env: NodeJS.ProcessEnv = process.env,
): RequestModelConfig {
  if(role === "material") return normalizeTaskModelConfig({
    model: env.OPENAI_MATERIAL_MODEL || env.OPENAI_CHAT_MODEL,
    baseURL: env.OPENAI_MATERIAL_BASE_URL || env.OPENAI_BASE_URL,
    apiKey: env.OPENAI_MATERIAL_API_KEY || env.OPENAI_API_KEY || "not-required",
    scope: "text",
  });
  // 文件正文解析保留独立服务，避免业务文字任务切换时连带改变解析模型。
  if (role === "parser") return normalizeTaskModelConfig({
    model: env.OPENAI_PARSER_MODEL || env.OPENAI_VISION_MODEL || "qwen3.6-27b",
    baseURL: env.OPENAI_PARSER_BASE_URL || env.OPENAI_VISION_URL,
    apiKey: env.OPENAI_PARSER_API_KEY || env.OPENAI_VISION_API_KEY || "not-required",
    scope: "vision",
  });
  if (role === "structured") {
    const source = env.AI_STRUCTURED_MODEL_SOURCE?.trim() || "chat";
    if (source !== "chat" && source !== "parser")
      throw new Error("AI_STRUCTURED_MODEL_SOURCE 必须为 chat 或 parser");
    const inherited = source === "parser" ? getTaskModelConfig("parser", env) : {
      model: env.OPENAI_CHAT_MODEL, baseURL: env.OPENAI_BASE_URL,
      apiKey: env.OPENAI_API_KEY || "not-required", scope: "text" as const,
    };
    return normalizeTaskModelConfig({
      model: env.OPENAI_STRUCTURED_MODEL || inherited.model,
      baseURL: env.OPENAI_STRUCTURED_BASE_URL || inherited.baseURL,
      apiKey: env.OPENAI_STRUCTURED_API_KEY || inherited.apiKey,
      scope: inherited.scope,
    });
  }
  return normalizeTaskModelConfig({
    model: env.OPENAI_AGENT_MODEL || env.OPENAI_CHAT_MODEL,
    baseURL: env.OPENAI_AGENT_BASE_URL || env.OPENAI_BASE_URL,
    apiKey: env.OPENAI_AGENT_API_KEY || env.OPENAI_API_KEY || "not-required",
    scope: "text",
  });
}
export const getStructuredModelConfig = () => getTaskModelConfig("structured");
export const getParserModelConfig = () => getTaskModelConfig("parser");
export function registerRequestModel(
  model: object,
  config: RequestModelConfig,
) {
  configurations.set(model, config);
}
export function requestModelConfig(model: object) {
  return configurations.get(model);
}
export function assertTaskModelConfigured(config: RequestModelConfig) {
  if (
    !config.model ||
    !config.baseURL ||
    /^(?:your-|placeholder)/i.test(config.model)
  )
    throw new Error(
      config.scope === "text"
        ? "请配置文字提取模型及生成服务：OPENAI_CHAT_MODEL / OPENAI_BASE_URL，或对应的 OPENAI_STRUCTURED_* / OPENAI_AGENT_* / OPENAI_MATERIAL_*。"
        : "请配置文件解析/图片模型：OPENAI_VISION_MODEL / OPENAI_VISION_URL，或独立的 OPENAI_PARSER_*；不会回退到文字生成模型。",
    );
}
