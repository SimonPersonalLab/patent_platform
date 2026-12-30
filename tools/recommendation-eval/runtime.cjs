const { loadEnvironment, installResolution } = require("../portable-runtime/vectorize-ipc.cjs");
const { inspectIpc } = require("./ipc-check.cjs");
const { dirname } = require("node:path");
const { hash } = require("./samples.cjs");

function reject(reason) {
  throw Object.assign(new Error(reason), { reason });
}

async function runtime() {
  const sources = loadEnvironment();
  installResolution();
  const source = "../../src/modules/patent-search/server/";
  const weights = await import(source + "recommendation-weights.ts");
  const { getPatentSearchConfig } = await import(source + "search/config.ts");
  const { createSearchRequest } = await import(source + "search/client.ts");
  const { getStructuredModelConfig, assertTaskModelConfigured } = await import("../../src/infrastructure/ai/task-model-config.ts");
  const model = getStructuredModelConfig();
  const config = getPatentSearchConfig();
  const env = process.env;
  const embedding = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL;
  const embeddingBase = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL;
  const fingerprint = hash(JSON.stringify([config?.url, config?.textIndex, env.IPC_REDIS_KEY,
    env.IPC_REDIS_VECTOR_KEY, env.IPC_DICTIONARY_VERSION, model.model, model.baseURL, embedding,
    embeddingBase, env.PATENT_EMBEDDING_VERSION]));
  let ipc, rankExpansions, generateKeywords;

  async function check({ checkOnly, needsKeywords }) {
    if (!config) throw Error("请设置 OPENSEARCH_URL 和完整专利库的 OPENSEARCH_TEXT_INDEX。");
    const request = createSearchRequest({ ...config, timeoutMs: 60000 });
    const info = await request(config.textIndex + "/_count");
    if (!Number.isSafeInteger(info.count) || !info.count) throw Error("专利文本索引为空或无法取得有效篇数。");
    const sample = /(^|[_.-])(sample|test|demo)([_.-]|$)/i.test(config.textIndex) || info.count <= 150;
    console.log(`文本索引 ${config.textIndex}，共 ${info.count.toLocaleString("zh-CN")} 篇。`);
    if (sample) console.warn("检测到样本库标记或篇数不超过 150，禁止将本次结果应用到正式排序。");
    if (!env.REDIS_URL || !env.IPC_REDIS_VECTOR_KEY?.trim())
      throw Error("请配置 REDIS_URL、IPC_REDIS_KEY 和 IPC_REDIS_VECTOR_KEY，工具不会自动构建向量。");
    if (!embedding || /^your-/i.test(embedding) || !embeddingBase)
      throw Error("请配置与建库一致的向量模型、服务地址及版本。");
    if (needsKeywords) assertTaskModelConfigured(model);
    ipc = await import(source + "ipc/recommendation.ts");
    ({ rankExpansions } = await import(source + "services/keyword-recommendation/evidence.ts"));
    if (needsKeywords) ({ generateKeywords } = await import(source + "services/keyword-recommendation/service.ts"));
    console.log("正在从 Redis 只读检查 IPC 字典和向量，请稍候…");
    const redisModule = await import(source + "ipc/ipc-redis.ts");
    const status = await inspectIpc({ ipc, redisModule, checkOnly, index: config.textIndex,
      population: info.count, sample, sources, dir: dirname(weights.weightsPath) });
    return {
      info: { index: config.textIndex, population: info.count, sample, ipc: status.total, embedding,
        model: needsKeywords ? model.model : undefined, fingerprint },
      search: body => request(config.textIndex + "/_search", body),
    };
  }

  async function collect(kind, row, { requireSemantic = false } = {}) {
    const { keywords, featureText } = row.input;
    let replay, sample;
    const evaluation = { requireSemantic, exclude: row.exclude, capture: fn => { replay = fn; } };
    if (kind === "keywords") {
      const groups = await generateKeywords({ coreKeyword: keywords[0], desiredCount: 5, featureText })
        .catch(() => reject("关键词生成失败，请检查文字模型服务"));
      const candidates = Object.entries(groups).flatMap(([relation, terms]) => terms.map(term => ({ term, relation })));
      const rows = await rankExpansions(keywords, featureText, candidates, AbortSignal.timeout(requireSemantic ? 120000 : 30000), evaluation)
        .catch(() => reject("关键词语料查询失败，请检查索引、字段和超时"));
      if (rows.some(r => !r.evidence.counts)) reject("全库词频统计不可用或超时");
      if (rows.some(r => r.evidence.sources.includes("模型") && !Number.isFinite(r.evidence.similarity))) reject("关键词向量缺失或调用超时");
    } else {
      const errors = [];
      const topic = [keywords.join("、"), featureText].filter(Boolean).join("\n").slice(0, 2000);
      await ipc.recommendIPC(topic, 5, {
        keywords, evaluation, signal: AbortSignal.timeout(requireSemantic ? 120000 : 30000),
        onEvidence: items => { sample = items[0]?.sample; },
        onDiagnostic: code => { if (code !== "IPC_NO_MATCH") errors.push(code); },
      }).catch(() => reject("IPC 依赖服务异常或超时"));
      if (errors.length) reject(errors.join("、"));
    }
    if (!replay) reject("没有有效的技术主题或排序数据");
    return { replay, sample };
  }
  return { ...weights, fingerprint, check, collect };
}
module.exports = { runtime };
