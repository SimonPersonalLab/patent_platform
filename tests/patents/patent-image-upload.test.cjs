require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
function load(path, modules, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name) => name === "@/infrastructure/ai/task-model" && modules["@langchain/openai"] ? require("../helpers/task-model-mock.cjs")(modules["@langchain/openai"], process.env, modules["@/infrastructure/ai/vision-model-config"]?.getVisionModelConfig) : modules[name] || require(name), process, console, ...globals });
  return exports;
}
function request(files) {
  const form = new FormData();
  files.forEach(([name, bytes]) => form.append("files", new File([bytes], name)));
  return new Request("http://localhost/api/patent/parse/files", { method: "POST", body: form });
}
function imageRoute(allowDocuments = false) {
  const calls = [];
  const service = {
    patentParseRequestSchema: { parse: (value) => value },
    PatentModelResponseError: class extends Error {},
    parsePatentContent: async (...args) => { calls.push(args); return { result: {}, meta: { inputTextLength: 0, analyzedTextLength: 0, truncated: false, includedSections: [], figureCount: args[1].length } }; },
    summarizePatentAnalyses: async () => ({}),
  };
  const api = load("app/api/patent/parse/files/route.ts", {
    "@/infrastructure/operations/cancellation": { cancellableRequest: async (_req, _owner, fn) => fn() },
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/patents/server/services/parse/service": service,
    "@/modules/disclosure/server/material-parser": {
      extractDisclosureMaterial: async () => { if (!allowDocuments) throw new Error("纯图片不能读取文献"); return "文献正文".repeat(30); },
      extractDocxImages: () => [],
    },
  }, { Request, Response, File, Buffer, TransformStream });
  return { ...api, calls };
}
test("多张图片作为一组解析，不添加文件名或虚构正文", async () => {
  const api = imageRoute();
  const response = await api.POST(request([["电池.png", png], ["流程.png", png]]));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.analyses.length, 1);
  assert.equal(body.data.analyses[0].meta.figureCount, 2);
  assert.equal(api.calls.length, 1);
  const [input, figures, options] = api.calls[0];
  assert(Object.values(input).every((value) => value === ""));
  assert.equal(options.imageOnly, true);
  assert.equal(figures[0].name, "第 1 张图片");
  assert.match(figures[0].dataUrl, /^data:image\/png;base64,/);
});
test("空上传、伪造图片和文献混合上传规则明确拒绝", async () => {
  const api = imageRoute();
  assert.equal((await api.POST(request([]))).status, 400);
  assert.equal((await api.POST(request([["伪造.png", Buffer.from("not image")]]))).status, 422);
  assert.equal((await api.POST(request([["a.docx", Buffer.from("a")], ["b.pdf", Buffer.from("b")], ["图.png", png]]))).status, 400);
  assert.equal(api.calls.length, 0);
});
test("单份文献与图片仍按原有联合解析处理", async () => {
  const api = imageRoute(true);
  const response = await api.POST(request([["专利.docx", Buffer.from("document")], ["附图.png", png]]));
  assert.equal(response.status, 200);
  assert.equal(api.calls.length, 1);
  assert.match(api.calls[0][0].description, /文献正文/);
  assert.equal(api.calls[0][1][0].name, "附图.png");
  assert.equal(api.calls[0][2], undefined);
});
test("纯图片提示仅传图片并使用视觉模型，不要求文字印证", async () => {
  const calls = [];
  const result = { inventionName: "", applicationType: "无法判断", technicalField: "", technicalProblem: "", technicalSolution: "", technicalEffect: "", technicalOverview: "" };
  const service = load("src/modules/patents/server/services/parse/service.ts", {
    "@/infrastructure/operations/fetch": { operationFetch: fetch },
    "@langchain/openai": { ChatOpenAI: class { constructor(config) { calls.push({ config }); } async invoke(messages) { calls[0].messages = messages; return { content: JSON.stringify(result), response_metadata: { finish_reason: "stop" } }; } } },
    "@/infrastructure/ai/structured-output": {
      compatibleModelFetch: () => fetch, jsonResponseFormat: () => undefined, structuredSchemaPrompt: () => "", deepSeekJsonModelKwargs: () => ({}) },
    "@/infrastructure/ai/vision-model-config": { getVisionModelConfig: () => ({ model: "vision-test", apiKey: "test" }) },
  });
  const input = { bibliographicData: "不应传入的文件信息", title: "", abstract: "", description: "不应传入的文本", claims: "", drawings: "" };
  await service.parsePatentContent(input, [{ name: "不应传入的文件名", mime: "image/png", dataUrl: "data:image/png;base64,abc" }], { imageOnly: true });
  assert.equal(calls[0].config.modelName, "vision-test");
  const messages = JSON.stringify(calls[0].messages);
  assert.match(messages, /只能依据用户提供的图片/);
  assert.match(messages, /data:image\/png;base64,abc/);
  assert.doesNotMatch(messages, /不应传入|相互印证/);
  result.customAnalysis = "图片未明确披露密封结构，无法判断防水性能。";
  const custom = await service.parsePatentContent(input, [{ name: "图", mime: "image/png", dataUrl: "data:image/png;base64,abc" }], { imageOnly: true, customFocus: "防水性能" });
  assert.equal(custom.result.customFocus, "防水性能");
  assert.equal(custom.result.customAnalysis, result.customAnalysis);
  assert.match(JSON.stringify(calls[0].messages), /防水性能/);
  assert.equal(custom.result.applicationType, "无法判断");
});
