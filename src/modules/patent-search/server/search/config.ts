import { isTokenHubVL } from "@/infrastructure/ai/tokenhub-embedding";

export interface PatentSearchConfig {
  url: string;
  username: string;
  password: string;
  apiKey: string;
  textIndex: string;
  semanticIndex: string;
  vectorField: string;
  vectorEnabled: boolean;
  vectorTopK: number;
  semanticMinScore?: number;
  semanticScoreGap?: number;
  hybridScoreGap?: number;
  evidenceLimit?: number;
  semanticBudget?: number;
  candidateLimit: number;
  timeoutMs: number;
  readinessTtlMs: number;
  embeddingModel: string;
  embeddingVersion: string;
  embeddingUrl: string;
  embeddingKey: string;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : fallback;
}

export function getPatentSearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): PatentSearchConfig | null {
  if (!env.OPENSEARCH_URL?.trim()) return null;
  const url = new URL(env.OPENSEARCH_URL);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("OPENSEARCH_URL 必须为不含凭据和查询参数的 HTTP(S) 地址");
  const name = (value: string | undefined, fallback: string) => {
    const result = value?.trim() || fallback;
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(result))
      throw new Error("OpenSearch 索引或字段名称无效");
    return result;
  };
  const model = env.PATENT_EMBEDDING_MODEL || env.OPENAI_EMBEDDING_MODEL || "";
  const embeddingUrl = env.PATENT_EMBEDDING_BASE_URL || env.OPENAI_EMBEDDING_BASE_URL ||
    env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  if (
    !env.OPENSEARCH_TEXT_INDEX?.trim() &&
    (env.OPENSEARCH_CORE_INDEX?.trim() ||
      env.OPENSEARCH_DESCRIPTION_INDEX?.trim())
  )
    throw new Error(
      "请将旧双索引配置迁移为 OPENSEARCH_TEXT_INDEX，完成单索引回填后再启用检索",
    );
  const textIndex = name(env.OPENSEARCH_TEXT_INDEX, "patents_text");
  const semanticIndex = name(env.OPENSEARCH_SEMANTIC_INDEX, "patents_semantic");
  if (textIndex === semanticIndex)
    throw new Error("文本索引与向量索引必须使用不同名称");
  return {
    url: url.toString().replace(/\/$/, ""),
    username: env.OPENSEARCH_USERNAME || "",
    password: env.OPENSEARCH_PASSWORD || "",
    apiKey: env.OPENSEARCH_API_KEY || "",
    textIndex,
    semanticIndex,
    vectorField: name(env.PATENT_VECTOR_FIELD, "title_abstract_vector"),
    vectorEnabled: env.PATENT_VECTOR_SEARCH_ENABLED !== "false",
    vectorTopK: integer(env.PATENT_VECTOR_TOP_K, 100, 1, 1000),
    semanticMinScore: integer(env.PATENT_SEMANTIC_MIN_SCORE_PCT, 65, 0, 100) / 100,
    semanticScoreGap: integer(env.PATENT_SEMANTIC_SCORE_GAP_PCT, 12, 0, 100) / 100,
    hybridScoreGap: integer(env.PATENT_HYBRID_SCORE_GAP_PCT, 6, 0, 100) / 100,
    evidenceLimit: integer(env.PATENT_EVIDENCE_LIMIT, 60, 0, 100),
    semanticBudget: integer(env.PATENT_SEMANTIC_BUDGET, 2048, 128, 10000),
    candidateLimit: integer(env.PATENT_SEARCH_CANDIDATES, 200, 20, 1000),
    timeoutMs: integer(env.OPENSEARCH_TIMEOUT_MS, 10000, 100, 60000),
    readinessTtlMs: integer(
      env.PATENT_VECTOR_READINESS_TTL_MS,
      30000,
      0,
      300000,
    ),
    embeddingModel: model,
    embeddingVersion: env.PATENT_EMBEDDING_VERSION || model,
    embeddingUrl,
    embeddingKey:
      env.PATENT_EMBEDDING_API_KEY ||
      env.OPENAI_EMBEDDING_API_KEY ||
      (!isTokenHubVL(model, embeddingUrl) && env.OPENAI_API_KEY) ||
      "",
  };
}
