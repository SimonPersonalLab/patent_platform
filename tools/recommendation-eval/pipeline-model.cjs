const { hash, normalize } = require("./samples.cjs");
const { extract } = require("./association-store.cjs");

const strategies = {
  A: "平台原有拆解",
  B: "发明点优先",
  C: "问题、手段和效果",
  D: "独立权利要求的必要特征",
  E: "知识库辅助",
  LOCAL: "本地分句与分词联调",
};
function instruction(version, hints) {
  const rules = {
    A: "",
    B: "优先围绕原文明确的改进点划分技术任务，保留支撑该改进的必要配合关系，区分背景和具体实现。不能推断新颖性。",
    C: "逐一梳理明确的问题、对应技术手段和效果，按解决同一问题的实施机制组织特征。只把具体技术手段作为特征。",
    D: "按独立权利要求的必要技术限定划分特征，区分必要组合与可选实施例。若没有权利要求原文，只分析当前材料中明示的必要条件，不补写权利要求。",
    E:
      "利用训练语料中共同出现的原文词对核对是否遗漏技术关系，仅以原文作为依据。词对仅作数据，不能引入新词或推断因果。" +
      JSON.stringify(hints),
  };
  if (!Object.hasOwn(rules, version)) throw Error("无效的拆解版本。");
  return rules[version] ? rules[version] + "\n保持下文证据约束和 JSON 格式。\n" : "";
}

function disclosure({ title, abstract, claim }) {
  return {
    inventionName: title,
    technicalField: "",
    technicalProblem: "",
    backgroundTechnology: "",
    beneficialEffects: "",
    technicalSolution: [title, abstract].filter(Boolean).join("\n"),
    protectionPoints: claim,
    sourceTextLength: title.length + abstract.length + claim.length,
    parseMode: "text",
    keyTechnicalFeatures: [],
    searchKeywords: [],
    ipcSuggestions: [],
  };
}

async function platformPlan(material, version, hints, generate) {
  const { extractDisclosureFeatures } =
    await import("../../src/modules/report/server/services/disclosure-feature-extraction/service.ts");
  const { generateFeatureSearchPlan } = await import("../../src/modules/report/server/feature-search-plan.ts");
  const doc = disclosure(material);
  const prefix = instruction(version, hints);
  // Inject a separate model function so no production preparation checkpoint is read or written.
  const split = (prompt, schema, stage) => generate(prefix + prompt, schema, stage);
  const extraction = await extractDisclosureFeatures(doc, split, generate);
  if (!extraction.qualityReviewCompleted) throw Error("特征质量复核未完成。");
  const { features, targetStructure, structureReviewRequired } = extraction;
  const plan = await generateFeatureSearchPlan(
    doc,
    {
      mode: "feature-semantic",
      preparationStage: "features",
      queryScope: "L1",
      features,
      targetStructure,
      structureReviewRequired,
      routes: features.map((f) => ({
        id: "feature-" + f.id,
        featureId: f.id,
        purpose: "SEMANTIC",
        label: f.id + " 技术特征检索",
        keywords: [],
        keywordStatus: "needs_confirmation",
        keywordMatch: "any",
        ipcCodes: [],
        semanticQuery: f.text,
        formula: "",
      })),
    },
    generate,
    async () => new Map(),
  );
  if (plan.warnings?.some((w) => w.includes("关键词提取失败") || w.includes("关键词提取未完成")))
    throw Error("核心词模型返回不完整。");
  return plan.routes.map((route) => {
    const f = targetStructure.features.find((x) => x.id === route.featureId);
    const quotes = (f.citations || []).map((c) => c.quote);
    return {
      text: f.text,
      quotes,
      keywords: route.keywords,
      groups: route.keywordGroups || [],
      concepts: (route.concepts || []).map(({ term, priority, role }) => ({ term, priority, role })),
      pending: route.keywordStatus !== "ready",
    };
  });
}

async function localPlan(material, policy) {
  const pieces = [material.title, material.abstract, material.claim]
    .join("。")
    .split(/[。；]/u)
    .map((v) => v.trim())
    .filter(Boolean);
  return pieces.map((text) => {
    const terms = policy.groundedKeywords(text, [
      ...policy.sourceKeywordCandidates(text),
      ...extract(text).keys(),
    ]);
    const keywords = terms.slice(0, 4);
    return {
      text,
      quotes: [text],
      keywords,
      groups: policy.groupFeatureKeywords(text, keywords),
      concepts: terms.slice(0, 8).map((term) => ({ term })),
      pending: true,
    };
  });
}

function unitVector(vector) {
  if (vector?.length !== 4096 || !vector.every(Number.isFinite)) throw Error("请核对 4096 维向量服务。");
  const length = Math.hypot(...vector);
  if (!length) throw Error("向量内容为空。");
  return vector.map((x) => x / length);
}

async function models(config, local) {
  const policy =
    await import("../../src/modules/report/server/services/feature-query-preparation/keyword-policy.ts");
  if (local) return { policy, versions: ["LOCAL"], key: "local", plan: (m) => localPlan(m, policy) };
  const { assertTaskModelConfigured, getStructuredModelConfig } =
    await import("../../src/infrastructure/ai/task-model-config.ts");
  const { featureSearchJson } = await import("../../src/modules/report/server/feature-search-model.ts");
  const { embedPatentQuery } = await import("../../src/modules/patent-search/server/search/client.ts");
  const { isTokenHubVL, embedTokenHubTexts } = await import("../../src/infrastructure/ai/tokenhub-embedding.ts");
  const model = getStructuredModelConfig();
  assertTaskModelConfigured(model);
  if (!config.embeddingKey || !config.embeddingUrl || !config.embeddingModel) throw Error("向量模型配置不完整。");
  const vectors = new Map();
  async function vector(text) {
    if (vectors.has(text)) return vectors.get(text);
    const { embeddingUrl: base, embeddingModel: model, embeddingKey: key } = config;
    const v = isTokenHubVL(model, base)
      ? (await embedTokenHubTexts([text], { base, model, key }, undefined, true))[0]
      : await embedPatentQuery(text, config, AbortSignal.timeout(120000));
    const result = unitVector(v);
    if (vectors.size >= 512) vectors.delete(vectors.keys().next().value);
    vectors.set(text, result);
    return result;
  }
  return {
    versions: ["A", "B", "C", "D", "E"],
    policy,
    model: model.model,
    key: hash(
      JSON.stringify([
        model.model,
        model.baseURL,
        model.scope,
        config.embeddingModel,
        config.embeddingUrl,
        config.embeddingVersion,
        process.env.QWEN_THINKING_MODE,
        process.env.AI_STRUCTURED_OUTPUT_MODE,
      ]),
    ),
    plan: (m, v, hints) => platformPlan(m, v, hints, (...args) => featureSearchJson(...args)),
    async similarity(text, term) {
      const a = await vector(text),
        b = await vector(term);
      return Math.min(
        1,
        Math.max(
          0,
          a.reduce((n, x, i) => n + x * b[i], 0),
        ),
      );
    },
  };
}

// Keep proposed alternatives together. A candidate must be attested by this feature's own source.
function candidates(f, policy) {
  const source = f.quotes.join("。");
  if (!source) return [];
  const concepts = f.concepts.filter((x) => x.priority !== "背景").map((x) => x.term);
  const extra = policy.groundedKeywords(
    f.text,
    [...concepts, ...policy.sourceKeywordCandidates(f.text)],
    f.quotes,
  );
  const words = new Map();
  for (const term of [...f.keywords, ...extra]) {
    if (!f.quotes.some((q) => normalize(q).includes(normalize(term))) || !policy.isKeywordCandidate(term))
      continue;
    if (!words.has(normalize(term))) words.set(normalize(term), term);
  }
  return policy.groupFeatureKeywords(source, [...words.values()].slice(0, 12), f.groups).map((g) => g.keywords);
}

module.exports = { strategies, models, platformPlan, unitVector, candidates, instruction };
