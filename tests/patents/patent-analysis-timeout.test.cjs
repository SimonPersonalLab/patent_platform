require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(path, modules, globals = {}) {
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    {
      exports,
      require: (name) => modules[name] || require(name),
      process,
      console: { error() {} },
      ...globals,
    },
  );
  return exports;
}

test("解析服务限制模型超时和重试，保留 404 并将服务故障转换成 JSON", async () => {
  let config, options;
  let failure = false;
  let exists = true;
  let searchFailure = false;
  const api = load("src/modules/patents/server/analysis.ts", {
    "@/infrastructure/operations/fetch": { operationFetch: fetch },
    "next/server": {
      NextResponse: { json: (data, init) => Response.json(data, init) },
    },
    "@langchain/openai": {
      ChatOpenAI: class {
        constructor(value) {
          config = value;
        }
        async invoke(_prompt, value) {
          options = value;
          if (failure) throw new Error("模型服务不可用");
          return { content: "基于摘要解析" };
        }
      },
    },
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async () => {
        if (searchFailure) throw new Error("数据库不可用");
        return { items: exists ? [{ id: "id" }] : [] };
      },
    },
  });
  const request = new Request("http://localhost/analysis");
  const context = { params: Promise.resolve({ id: "id" }) };
  const success = await api.analyzePatentRequest(request, context);
  assert.equal(success.status, 200);
  assert.equal((await success.json()).data.content, "基于摘要解析");
  assert.equal(config.timeout, 60_000);
  assert.equal(config.maxRetries, 1);
  assert.equal(options.signal, request.signal);
  exists = false;
  assert.equal((await api.analyzePatentRequest(request, context)).status, 404);
  exists = true;
  failure = true;
  const failed = await api.analyzePatentRequest(request, context);
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /请稍后重试/);
  searchFailure = true;
  assert.equal((await api.analyzePatentRequest(request, context)).status, 500);
});

test("网络失败或非 JSON 响应后解除加载并允许重试", async () => {
  let state = [],
    cursor = 0;
  let response = () => {
    throw new TypeError("Failed to fetch");
  };
  const jsx = (type, props) => ({ type, props });
  const component = load(
    "src/modules/patents/components/patent-analysis-button.tsx",
    {
      react: {
        useState(initial) {
          const index = cursor++;
          if (!(index in state)) state[index] = initial;
          return [
            state[index],
            (value) => {
              state[index] = value;
            },
          ];
        },
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "react-markdown": { default: "Markdown" },
      "@/shared/ui/button": { Button: "Button" },
    },
    {
      fetch: async (...args) => response(...args),
      AbortSignal,
      Error,
      TypeError,
      SyntaxError,
    },
  );
  const render = () => {
    cursor = 0;
    return component.PatentAnalysisButton({ id: "id" });
  };
  const button = () => render().props.children[0];
  await button().props.onClick();
  assert.equal(state[2], false);
  assert.match(state[1], /连接失败/);
  assert.equal(button().props.disabled, false);
  response = async () => ({
    ok: false,
    json: async () => {
      throw new SyntaxError("bad JSON");
    },
  });
  await button().props.onClick();
  assert.equal(state[2], false);
  assert.equal(button().props.disabled, false);
  response = async () => ({
    ok: true,
    json: async () => ({ data: { content: "解析结果" } }),
  });
  await button().props.onClick();
  assert.equal(state[0], "解析结果");
  assert.equal(state[1], "");
  assert.equal(state[2], false);
});
