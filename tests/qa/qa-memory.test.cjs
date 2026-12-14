require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const compile = (file) =>
  ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
require.extensions[".ts"] = (module, filename) =>
  module._compile(compile(filename), filename);
const { getQaMemorySettings } = require("../../src/infrastructure/ai/qa-memory-config.ts");
const {
  summarizeEvidenceTurn,
  recallQaEvidenceSchema,
} = require("../../src/modules/qa/server/rag/evidence-history.ts");
const { QaEvidenceSession } = require("../../src/modules/qa/server/rag/patent-qa.ts");

test("观察记忆默认启用、Token预算可配置、错误配置不能静默接受", () => {
  assert.deepEqual(getQaMemorySettings({}), {
    enabled: true,
    messageTokens: 12000,
    observationTokens: 16000,
  });
  assert.equal(
    getQaMemorySettings({ QA_OBSERVATIONAL_MEMORY_ENABLED: "false" }).enabled,
    false,
  );
  for (const env of [
    { QA_OBSERVATIONAL_MEMORY_ENABLED: "yes" },
    { QA_MEMORY_MESSAGE_TOKENS: "1" },
    { QA_MEMORY_OBSERVATION_TOKENS: "NaN" },
  ])
    assert.throws(() => getQaMemorySettings(env));
});

test("问答单独使用会话级OM和原文回查，不影响其他智能体；可回退消息窗口", () => {
  const load = (enabled) => {
    const exports = {};
    vm.runInNewContext(compile("src/infrastructure/ai/memory.ts"), {
      exports,
      require(name) {
        if (name === "@mastra/memory")
          return {
            Memory: class {
              constructor(config) {
                this.config = config;
              }
            },
          };
        if (name === "../database/mastra-store") return { mastraStore: "shared-postgres" };
        if (name === "./model")
          return { patentMemoryModel: "configured-provider" };
        if (name === "./qa-memory-config")
          return {
            ...require("../../src/infrastructure/ai/qa-memory-config.ts"),
            getQaMemorySettings: () =>
              getQaMemorySettings({
                QA_OBSERVATIONAL_MEMORY_ENABLED: String(enabled),
              }),
          };
        throw Error(name);
      },
    });
    return exports;
  };
  const { patentMemory, qaMemory } = load(true);
  assert.equal(patentMemory.config.options.lastMessages, 20);
  const om = qaMemory.config.options.observationalMemory;
  assert.equal(om.scope, "thread");
  assert.equal(om.retrieval.scope, "thread");
  assert.equal(om.retrieval.vector, false);
  assert.equal(om.model, "configured-provider");
  assert.equal(om.observation.bufferTokens, false);
  assert.equal(om.observation.continuationHints.suggestedResponse, false);
  assert.equal(om.reflection.continuationHints.currentTask, false);
  assert.equal(qaMemory.config.options.workingMemory.enabled, false);
  assert.equal(load(false).qaMemory.config.options.lastMessages, 20);
});

const patent = (id, number) => ({
  id,
  number,
  docNumber: `CN12345678${id}A`,
  title: `专利${id}`,
  applicant: "申请人",
  pubDate: "2024-01-01",
  abstract: `原始摘要${id}`,
});
const source = (id, number) => ({
  id,
  number,
  knowledgeBaseId: "kb",
  knowledgeId: "doc",
  title: id,
  content: "原始资料",
  score: 1,
});
const stored = {
  status: "ready",
  query: "旧检索主题",
  question: "最初的技术问题",
  context: "",
  sources: [source("old", 6)],
  patents: [patent("1", 1), patent("2", 2)],
};

test("逐轮索引保留原始顺序和问题，不把旧记录猜测成某个轮次", () => {
  const summary = summarizeEvidenceTurn("answer-1", 1, stored);
  assert.equal(summary.question, "最初的技术问题");
  assert.equal(summary.patents[1].id, "2");
  assert.equal(summary.patents[1].number, 2);
  assert.equal(summarizeEvidenceTurn("legacy", null, stored).turnNumber, null);
  assert.equal(
    recallQaEvidenceSchema.safeParse({ action: "read" }).success,
    false,
  );
  assert.equal(
    recallQaEvidenceSchema.safeParse({
      action: "read",
      turnNumber: 1,
      messageId: "x",
    }).success,
    false,
  );
  assert.equal(
    recallQaEvidenceSchema.parse({
      action: "read",
      turnNumber: "1",
      messageId: "",
    }).turnNumber,
    1,
  );
});

function sessionWithArchive() {
  const summary = summarizeEvidenceTurn("answer-1", 1, stored);
  const session = new QaEvidenceSession(
    {
      search: async () => {
        throw Error("不应重新检索替代旧证据");
      },
      materials: async (ids) =>
        new Map(
          ids.map((id) => [
            id,
            {
              claims: "权利要求",
              description: "说明书",
              drawings: "",
              availableSections: ["claims", "description"],
            },
          ]),
        ),
      knowledge: async () => ({ ...stored, sources: [source("new", 1)] }),
      listEvidence: async (before) => (before === 1 ? [] : [summary]),
      readEvidence: async (input) =>
        input.turnNumber === 1 || input.messageId === "answer-1"
          ? { ...summary, result: stored }
          : null,
    },
    [],
    [],
    () => {},
  );
  return session;
}

test("较早轮次的第二件专利可从原始证据定位，再读取正文并生成本轮引用", async () => {
  const session = sessionWithArchive();
  assert.equal((await session.detail(["2"])).status, "error");
  const list = await session.recallEvidence({ action: "list" });
  assert.equal(list.turns[0].patents[1].id, "2");
  const old = await session.recallEvidence({ action: "read", turnNumber: 1 });
  assert.equal(old.items[1].originalNumber, 2);
  assert.equal(old.items[1].abstract, "原始摘要2");
  assert.equal(
    (await session.detail(["2"])).items[0].material.includes("权利要求"),
    true,
  );
});

test("旧知识库编号重排后，新增检索不能覆盖历史证据或已输出引用", async () => {
  const session = sessionWithArchive();
  await session.recallEvidence({ action: "read", messageId: "answer-1" });
  assert.equal(session.result.sources[0].number, 1);
  const found = await session.knowledge("新的流程问题");
  assert.equal(found.sources[0].number, 2);
  assert.equal(session.result.sources[0].id, "old");
  assert.equal(session.result.sources[1].id, "new");
  assert.match(found.context, /"number":2/);
});

test("不存在的轮次、另一会话的ID不能激活专利；列表只返回有限元信息", async () => {
  const session = sessionWithArchive();
  const missing = await session.recallEvidence({
    action: "read",
    messageId: "other-thread-answer",
  });
  assert.equal(missing.status, "empty");
  assert.equal(session.result.patents.length, 0);
  assert.equal(
    (await session.recallEvidence({ action: "list", beforeTurn: 1 })).turns
      .length,
    0,
  );
  const summary = summarizeEvidenceTurn("answer-1", 1, stored);
  assert.equal("abstract" in summary.patents[0], false);
});

test("历史证据列表为编号记录和无编号旧记录分别提供下一页游标", async () => {
  const make = (turns) =>
    new QaEvidenceSession(
      {
        search: async () => {},
        materials: async () => new Map(),
        knowledge: async () => stored,
        listEvidence: async () => turns,
      },
      [],
      [],
      () => {},
    );
  const numbered = Array.from({ length: 10 }, (_, index) =>
    summarizeEvidenceTurn(`answer-${20 - index}`, 20 - index, stored),
  );
  assert.deepEqual(
    (await make(numbered).recallEvidence({ action: "list" })).nextCursor,
    { beforeTurn: 11 },
  );
  const legacy = Array.from({ length: 10 }, (_, index) =>
    summarizeEvidenceTurn(`legacy-${20 - index}`, null, stored),
  );
  assert.deepEqual(
    (await make(legacy).recallEvidence({ action: "list" })).nextCursor,
    { beforeMessageId: "legacy-11" },
  );
});
