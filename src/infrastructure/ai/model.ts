import { createOpenAI } from "@ai-sdk/openai";
import { compatibleModelFetch } from "./structured-output";
import {
  getTaskModelConfig,
  assertTaskModelConfigured,
} from "./task-model-config";

const agentConfig = getTaskModelConfig("agent");
const agentTransport = compatibleModelFetch(undefined, agentConfig);
const agentProvider = createOpenAI({
  apiKey: agentConfig.apiKey,
  baseURL: agentConfig.baseURL,
  name: "patent-platform-text-agent",
  fetch: (input, init) => {
    assertTaskModelConfigured(agentConfig);
    return agentTransport(input, init);
  },
});
// 智能体声明的模型就是实际请求模型，日志与网络请求保持一致。
export const patentAgentModel = agentProvider.chat(agentConfig.model!);

const textProvider = createOpenAI({
  apiKey: process.env.OPENAI_API_KEY || "not-required",
  baseURL: process.env.OPENAI_BASE_URL,
  name: "patent-platform-text",
  fetch: compatibleModelFetch(undefined, {
    scope: "text",
    model: process.env.OPENAI_CHAT_MODEL,
    baseURL: process.env.OPENAI_BASE_URL,
  }),
});
export const patentMemoryModel = textProvider.chat(
  process.env.QA_MEMORY_MODEL ||
    process.env.OPENAI_CHAT_MODEL ||
    "deepseek:671b",
);

const structuredConfig = getTaskModelConfig("structured");
const structuredTransport = compatibleModelFetch(undefined, structuredConfig);
export const patentStructuredModel = createOpenAI({
  apiKey: structuredConfig.apiKey,
  baseURL: structuredConfig.baseURL,
  name: "patent-platform-text-structured",
  fetch: (input, init) => {
    assertTaskModelConfigured(structuredConfig);
    return structuredTransport(input, init);
  },
}).chat(structuredConfig.model!);
