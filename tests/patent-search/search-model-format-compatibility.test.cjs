require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm"), ts = require("typescript");
const contracts = require("../../src/modules/patent-search/contracts/agent.ts");
const base = { topic: "电池散热", keywords: ["电池", "散热"], keywordGroups: [{ keywords: ["电池"], operator: "AND" }, { keywords: ["散热"], operator: "AND" }], ipcCodes: [] };
function load(file, imports) {
  const context = { exports: {}, AbortSignal, require: name => name in imports ? imports[name] : name === "../ipc/diagnostics" ? require("../../src/modules/patent-search/server/ipc/diagnostics.ts") : require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return context.exports;
}
test("截图中的空 keywordExpression 按省略处理，非法非空表达式仍拒绝", async () => {
  const { validateModelSearchStrategy } = require("../../src/modules/patent-search/server/search-strategy/format.ts");
  for (const value of ["", "  ", null, undefined]) {
    const strategy = await validateModelSearchStrategy({ ...base, keywordExpression: value }, async () => { throw Error("空可选字段不应触发模型修复"); });
    assert.equal(strategy.keywordExpression, undefined);
    assert.deepEqual(strategy.keywords, base.keywords);
  }
  for (const value of [123, {}, "电池 AND", "(电池 OR 散热"])
    assert.equal(contracts.patentSearchStrategySchema.safeParse({ ...base, keywordExpression: value }).success, false);
});

test("IPC 非法 JSON 或推荐超时返回合法空建议和警告，不阻塞检索工具流程", async () => {
  for (const failure of [new SyntaxError("Expected ':' after property name in JSON"), Object.assign(new Error("Request timed out"), { name: "TimeoutError" })]) {
    const tools = load("src/modules/patent-search/server/tools/search-tools.ts", {
      "@mastra/core/tools": { createTool: definition => definition },
      "@/modules/patent-search/server/services/keyword-recommendation/service": {},
      "@/modules/patent-search/server/services/search-formula-generation/service": { recommendIPC: async () => { throw failure; } },
      "@/modules/patent-search/server/services/patent-search/service": {},
      "@/modules/patent-search/server/search/client": {},
      "../../contracts/agent": contracts, "../search-approval": {},
    });
    const result = await tools.recommendIpcTool.execute({ topic: "电池散热" });
    assert.equal(tools.recommendIpcTool.outputSchema.safeParse(result).success, true);
    assert.equal(result.items.length, 0);
    assert.match(result.warning, /IPC_RECOMMENDATION_FAILED/);
    assert.match(result.nextAction, /不得自行编造/);
  }
});

test("格式修复使用共用协议适配和本地 Schema 校验，不依赖 Mastra 的 object 返回", async () => {
  let invokes = 0;
  const module = load("src/modules/patent-search/server/search-strategy/format-agent.ts", {
    "@/infrastructure/ai/runtime-config": { auxiliaryModelTimeoutMs: () => 1000 },
    "@/infrastructure/ai/task-model": { createStructuredModel: () => ({}) },
    "@/infrastructure/ai/structured-output": { compatibleStructuredOutput: (_model, schema) => ({ invoke: async () => { invokes++; return schema.parse({ keywordGroups: base.keywordGroups }); } }) },
    "../../contracts/agent": contracts,
  });
  const result = await module.repairSearchStrategyFormat({ ...base, keywordGroups: "broken" }, [{ path: ["keywordGroups"] }]);
  assert.deepEqual(result.keywords, base.keywords);
  assert.equal(result.keywordGroups.length, 2);
  assert.equal(invokes, 1);
});

test("内网 DeepSeek 的 prompt_json 格式修复不发送强制 response_format，返回仍严格校验", async () => {
  const config = { OPENAI_STRUCTURED_MODEL: "deepseek:671b", OPENAI_STRUCTURED_BASE_URL: "http://mock.invalid/v1", OPENAI_STRUCTURED_API_KEY: "synthetic-key", AI_STRUCTURED_OUTPUT_MODE: "prompt_json", AI_TEXT_MODEL_FAMILY: "auto" };
  const previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);
  const { ChatOpenAI } = require("@langchain/openai");
  const original = ChatOpenAI.prototype.invoke;
  let invalid = false;
  ChatOpenAI.prototype.invoke = async (_prompt, options) => {
    assert.equal(options.response_format, undefined);
    return { content: invalid ? '{"keywordGroups":undefined}' : JSON.stringify({ keywordGroups: base.keywordGroups }) };
  };
  try {
    const module = require("../../src/modules/patent-search/server/search-strategy/format-agent.ts");
    const raw = { ...base, keywordGroups: "broken" };
    assert.equal((await module.repairSearchStrategyFormat(raw, [{ path: ["keywordGroups"] }])).keywordGroups.length, 2);
    invalid = true;
    await assert.rejects(module.repairSearchStrategyFormat(raw, [{ path: ["keywordGroups"] }]), /不是合法JSON/);
  } finally {
    ChatOpenAI.prototype.invoke = original;
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
