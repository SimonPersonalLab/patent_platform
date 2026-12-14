/** 慢速内网部署使用 slow；未设置时保留标准部署的等待时限。 */
export function slowModelProfile() {
  const profile = process.env.AI_RUNTIME_PROFILE || "standard";
  if (!["standard", "slow"].includes(profile)) throw new Error("AI_RUNTIME_PROFILE 必须为 standard 或 slow");
  return profile === "slow";
}

export function modelTimeout(name: string, standard: number, slow = standard) {
  const raw = process.env[name];
  if (!raw) return slowModelProfile() ? slow : standard;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 3600000)
    throw new Error(`${name} 必须为 100–3600000 范围内的毫秒数`);
  return value;
}

export const textModelTimeoutMs = () => modelTimeout("AI_TEXT_TIMEOUT_MS", 120000, 300000);
export const visionModelTimeoutMs = () => modelTimeout("AI_VISION_TIMEOUT_MS", 45000, 240000);
export const documentTimeoutMs = () => modelTimeout("AI_DOCUMENT_TIMEOUT_MS", 600000, 1800000);
export const agentTimeoutMs = () => modelTimeout("AI_AGENT_TIMEOUT_MS", 120000, 1800000);
export const agentStepTimeoutMs = () => modelTimeout("AI_AGENT_STEP_TIMEOUT_MS", 120000, 1800000);
export const auxiliaryModelTimeoutMs = () => modelTimeout("AI_AUXILIARY_TIMEOUT_MS", 15000, 120000);

/** 交底书同步操作最多十分钟；浏览器额外保留十秒以接收终止结果。 */
export const disclosureActionTimeoutMs = () =>
  Math.min(modelTimeout("AI_DISCLOSURE_TIMEOUT_MS", 180000, 600000), 600000);
export const reportWorkflowTimeoutMs = () =>
  Math.min(modelTimeout("REPORT_WORKFLOW_TIMEOUT_MS", 180000, 600000), 600000);

/** 文献分析的单次模型预算独立于通用文字任务，兼容较慢的公司模型。 */
export const reportClassificationModelTimeoutMs = () => Math.max(
  textModelTimeoutMs(), modelTimeout("REPORT_CLASSIFICATION_MODEL_TIMEOUT_MS", 600000, 900000),
);

/** 旧环境中的较短停滞时限不得先于单次模型请求触发。 */
export const reportAnalysisIdleTimeoutMs = () => Math.max(
  1200000,
  modelTimeout("REPORT_ANALYSIS_IDLE_TIMEOUT_MS", 1200000, 1200000),
  reportClassificationModelTimeoutMs() + 60000,
);
