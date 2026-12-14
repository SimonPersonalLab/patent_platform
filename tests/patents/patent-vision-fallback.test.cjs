require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(path, modules) {
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      require: (name) => name === "@/infrastructure/ai/task-model" && modules["@langchain/openai"] ? require("../helpers/task-model-mock.cjs")(modules["@langchain/openai"], process.env, modules["@/infrastructure/ai/vision-model-config"]?.getVisionModelConfig) : modules[name] || require(name),
      process,
      console: { error() {}, warn() {} },
      DOMException,
    },
  );
  return exports;
}

test("图文模型异常时直接报错，不能丢弃图片回退为文字解析", async () => {
  const calls = [];
  const result = {
    inventionName: "测试专利",
    applicationType: "发明",
    technicalField: "测试领域",
    technicalProblem: "测试问题",
    technicalSolution: "测试方案",
    technicalEffect: "测试效果",
    technicalOverview: "该方案通过可调支架限制组件位移，从而提高固定稳定性。",
  };
  const service = load("src/modules/patents/server/services/parse/service.ts", {
    "@/infrastructure/operations/fetch": { operationFetch: fetch },
    "@/infrastructure/ai/structured-output": {
      compatibleModelFetch: () => fetch,
      jsonResponseFormat: () => undefined,
      structuredSchemaPrompt: () => "",
      deepSeekJsonModelKwargs: () => ({}),
    },
    "@/infrastructure/ai/vision-model-config": {
      getVisionModelConfig: () => ({
        model: "vision-model",
        apiKey: "vision-key",
        baseURL: "https://vision.invalid/v1",
      }),
    },
    "@langchain/openai": {
      ChatOpenAI: class {
        constructor(config) {
          this.config = config;
          calls.push(config.modelName);
        }
        async invoke() {
          if (this.config.modelName === "vision-model")
            throw new Error("视觉模型服务不可用");
          return {
            content: JSON.stringify(result),
            response_metadata: { finish_reason: "stop" },
          };
        }
      },
    },
  });

  await assert.rejects(service.parsePatentContent(
    {
      bibliographicData: "文件名：测试.pdf",
      title: "",
      abstract: "测试专利正文".repeat(20),
      description: "",
      claims: "",
      drawings: "",
    },
    [
      {
        name: "PDF第1页.png",
        mime: "image/png",
        dataUrl: "data:image/png;base64,abc",
      },
    ],
  ), /视觉模型服务不可用/);
  assert.equal(calls[0], "vision-model");
  assert.equal(calls.length, 1);
});
