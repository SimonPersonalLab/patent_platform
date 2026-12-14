/** 图片读取显式使用独立视觉模型；不回退文本模型或文本接口。 */
export function getVisionModelConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    model: env.OPENAI_VISION_MODEL || "qwen3.6-27b",
    apiKey: env.OPENAI_VISION_API_KEY || "not-required",
    baseURL: env.OPENAI_VISION_URL,
  };
}
