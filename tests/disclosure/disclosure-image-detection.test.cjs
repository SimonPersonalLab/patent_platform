require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
require.extensions[".ts"] = (module, file) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    file,
  );
const contracts = require("../../src/modules/disclosure/contracts.ts");
function load(file, mocks, env = {}) {
  const code = ts.transpileModule(
    fs.readFileSync(require.resolve(file), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    },
  ).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) =>
      name === "@/infrastructure/ai/task-model" ? require("../helpers/task-model-mock.cjs")(mocks["@langchain/openai"], { OPENAI_VISION_MODEL: "fixture-vision", OPENAI_VISION_URL: "http://fixture.invalid/v1", OPENAI_API_KEY: "fixture", ...env }) : Object.hasOwn(mocks, name) ? mocks[name] : require(name),
    process: {
      env: {
        OPENAI_VISION_MODEL: "fixture-vision",
        OPENAI_VISION_URL: "http://fixture.invalid/v1",
        OPENAI_API_KEY: "fixture",
        ...env,
      },
    },
    console: { error() {}, warn() {} },
  });
  return module.exports;
}
function service(responses = [], env = {}) {
  const messages = [];
  const configurations = [];
  class Message {
    constructor(content) {
      this.content =
        content && typeof content === "object" && "content" in content
          ? content.content
          : content;
    }
  }
  const value = load(
    "../../src/modules/disclosure/server/services/image-detection/service.ts",
    {
      "@langchain/core/messages": {
        HumanMessage: Message,
        SystemMessage: Message,
      },
      "@langchain/core/runnables": {
        RunnableSequence: {
          from: (steps) => ({
            invoke: async (input) => {
              messages.push(steps[0](input));
              // 未特别指定类型的旧测试样例均表示工程结构图。
              const response = responses.shift();
              return response ? { imageType: "engineering", ...response } : response;
            },
          }),
        },
      },
      "@langchain/core/output_parsers": { JsonOutputParser: class {} },
      "@langchain/openai": {
        ChatOpenAI: class {
          constructor(config) {
            configurations.push(config);
          }
        },
      },
      "@/infrastructure/ai/vision-model-config": require("../../src/infrastructure/ai/vision-model-config.ts"),
      "@/modules/disclosure/contracts": contracts,
      "@/modules/disclosure/domain/image-detection-feedback": require("../../src/modules/disclosure/domain/image-detection-feedback.ts"),
    },
    env,
  );
  return { ...value, messages, configurations };
}
test("视觉核验明确要求检查有语义的彩色连线和整图用途", async () => {
  const s = service([{
    imageType: "flowchart", isWhiteBackground: true, isBlackLines: false, isLineDrawing: true,
    reason: "流程图线条清晰",
    review: {
      status: "warning", summary: "彩色路径及整图用途缺少说明", detectedLabels: ["T1"],
      issues: [
        { type: "附图说明不足", problem: "图中 T1 到控制器的红色连线缺少信号说明。", suggestion: "请说明红线代表哪一种输入信号。", quote: "控制器采集电池温度。" },
        "图名仅为流程图，请补充其展示的对象和用途。",
      ],
    },
  }]);
  const output = await s.detectImageProperties({
    imageUrl: "data:image/png;base64,AAAA", caption: "流程图", technicalSolution: "控制器采集电池温度。",
  });
  assert.equal(output.pass, true);
  assert.equal(output.review.status, "warning");
  assert.equal(output.review.issues.length, 2);
  assert.match(output.review.issues[0], /^附图说明不足：.*如何修改：.*相关原文：/);
  const prompt = s.messages[0][0].content;
  assert.match(prompt, /彩色线条、带编号的连线/);
  assert.match(prompt, /整图用途/);
  assert.match(prompt, /装饰色无需解释/);
});

test("图片检测使用独立视觉模型密钥和地址，同时兼容旧地址配置", () => {
  const independent = service([], {
    OPENAI_VISION_API_KEY: "vision-key",
    OPENAI_VISION_URL: "http://vision.invalid/v1",
  });
  assert.equal(independent.configurations[0].apiKey, "vision-key");
  assert.equal(
    independent.configurations[0].configuration.baseURL,
    "http://vision.invalid/v1",
  );
  const legacy = service();
  assert.equal(legacy.configurations[0].apiKey, "not-required");
  assert.equal(
    legacy.configurations[0].configuration.baseURL,
    "http://fixture.invalid/v1",
  );
});
test("white background and black features cannot let a grayscale photograph pass", () => {
  const s = service();
  const result = s.parseImageDetectionResult({
    isWhiteBackground: true,
    isBlackLines: true,
    isLineDrawing: false,
    pass: true,
    reason: "灰度照片",
  });
  assert.equal(result.pass, false);
  assert.equal(
    s.parseImageDetectionResult({ ...result, isLineDrawing: true, pass: false })
      .pass,
    true,
  );
});
test("彩色流程图允许彩色节点、连线和浅色背景，不被黑白标志否决",()=>{
 const s=service();
 const result=s.parseImageDetectionResult({imageType:"flowchart",isWhiteBackground:false,isBlackLines:false,isLineDrawing:true,pass:false,reason:"彩色线条请改黑白"});
 assert.equal(result.pass,true);
 assert.match(result.reason,/流程图.*通过.*色彩/);
 assert.doesNotMatch(result.reason,/改黑白/);
});
test("同样的彩色线稿作为工程结构图时不能通过",()=>{
 const s=service();
 const result=s.parseImageDetectionResult({imageType:"engineering",isWhiteBackground:true,isBlackLines:false,isLineDrawing:true,pass:true,reason:"工程结构图存在彩色线条"});
 assert.equal(result.pass,false);
 assert.equal(s.parseImageDetectionResult({...result,isBlackLines:true}).pass,true);
});
test("流程图仍要求清晰，不能将照片、模糊图片和未分类图片放行",()=>{
 const s=service();
 const input={imageType:"flowchart",isWhiteBackground:true,isBlackLines:true,isLineDrawing:false,reason:"文字模糊"};
 assert.equal(s.parseImageDetectionResult(input).pass,false);
 const unknown=s.parseImageDetectionResult({...input,imageType:"unknown",isLineDrawing:true});
 assert.equal(unknown.pass,false);assert.match(unknown.reason,/人工复核/);
});
test("新视觉响应缺少图片类型时提示人工复核，不要求未知彩色图片一律改黑白",async()=>{
 const s=service([{imageType:undefined,isWhiteBackground:false,isBlackLines:false,isLineDrawing:true,reason:"彩色图片"}]);
 const result=await s.detectImageProperties({imageUrl:"fixture"});
 assert.equal(result.pass,false);assert.equal(result.imageType,"unknown");assert.match(result.reason,/人工复核/);assert.doesNotMatch(result.reason,/改为黑色/);
});
test("彩色流程图格式与图文一致性独立判断，仍保留正文不匹配的问题",async()=>{
 const s=service([{imageType:"flowchart",isWhiteBackground:false,isBlackLines:false,isLineDrawing:true,reason:"可读彩色流程图",review:{status:"warning",summary:"分支条件与正文不一致",detectedLabels:["T1"],issues:["正文条件为T2，图中条件为T1，请核对。"]}}]);
 const result=await s.detectImageProperties({imageUrl:"fixture",caption:"控制流程图",technicalSolution:"按T2进行判断。"});
 assert.equal(result.pass,true);assert.equal(result.review.status,"warning");assert.match(result.review.issues[0],/T2/);
 const prompt=s.messages[0][0].content;
 assert.match(prompt,/流程图允许彩色/);assert.match(prompt,/工程结构图必须采用白底黑色线条/);
});
test("missing line-art determination or string booleans fail validation", () => {
  const s = service();
  assert.throws(() =>
    s.parseImageDetectionResult({
      isWhiteBackground: true,
      isBlackLines: true,
      reason: "旧结果缺少图像类型",
    }),
  );
  assert.throws(() =>
    s.parseImageDetectionResult({
      isWhiteBackground: true,
      isBlackLines: true,
      isLineDrawing: "false",
      reason: "无效布尔值",
    }),
  );
});
test("merged review retains evidence fields and labels bounded text as truncated", async () => {
  const s = service([
    {
      isWhiteBackground: true,
      isBlackLines: true,
      isLineDrawing: true,
      reason: "格式通过",
      review: {
        status: "warning",
        summary: "标号未解释",
        detectedLabels: ["1"],
        issues: ["请补充标号1"],
      },
    },
  ]);
  const result = await s.detectImageProperties({
    imageUrl: "data:image/png;base64,AA==",
    caption: "图1",
    technicalSolution: "甲".repeat(16001),
  });
  assert.equal(result.review.status, "warning");
  assert.equal(result.review.detectedLabels[0], "1");
  assert.equal(s.messages.length, 1);
  const data = JSON.parse(s.messages[0][1].content[0].text);
  assert.equal(data.technicalSolution.length, 16000);
  assert.equal(data.truncated, true);
  assert.equal(data.caption, "图1");
});
function route() {
  const calls = { format: 0, review: 0 };
  const detection = {
    isWhiteBackground: true,
    isBlackLines: true,
    isLineDrawing: true,
    pass: true,
    reason: "白底黑色线稿",
  };
  const { POST } = load("../../app/api/disclosure/image-detection/route.ts", {
    "next/server": {
      NextResponse: { json: (body, init) => Response.json(body, init) },
    },
    "../../../../src/modules/disclosure/server/services/image-detection/service":
      {
        detectImageProperties: async (input) => {
          calls.format++;
          return input.caption === undefined
            ? detection
            : {
                ...detection,
                review: {
                  status: "failed",
                  summary: "核验未完成",
                  detectedLabels: [],
                  issues: [],
                },
              };
        },
      },
  });
  const request = (body) => ({ json: async () => body });
  return { POST, calls, request };
}
test("one model response with invalid review preserves valid format results", async () => {
  const s = service([
    {
      isWhiteBackground: true,
      isBlackLines: true,
      isLineDrawing: true,
      reason: "格式通过",
      review: { status: "passed" },
    },
  ]);
  const result = await s.detectImageProperties({
    imageUrl: "data:image/png;base64,AA==",
    caption: "图1",
    technicalSolution: "控制器连接传感器",
  });
  assert.equal(result.pass, true);
  assert.equal(result.review.status, "failed");
  assert.equal(s.messages.length, 1);
});
test("missing contextual materials cannot produce a passed review", async () => {
  const s = service([
    {
      isWhiteBackground: true,
      isBlackLines: true,
      isLineDrawing: true,
      reason: "格式通过",
      review: {
        status: "passed",
        summary: "一致",
        detectedLabels: [],
        issues: [],
      },
    },
  ]);
  const result = await s.detectImageProperties({
    imageUrl: "data:image/png;base64,AA==",
    caption: "",
    technicalSolution: "",
  });
  assert.equal(result.pass, true);
  assert.equal(result.review.status, "warning");
  assert.equal(s.messages.length, 1);
});
test("legacy image-only API remains compatible and does not require a review request", async () => {
  const r = route();
  const response = await r.POST(
    r.request({ imageUrl: "data:image/png;base64,AA==" }),
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).pass, true);
  assert.equal(r.calls.format, 1);
  assert.equal(r.calls.review, 0);
});
test("optional contextual review failure retains successful format detection", async () => {
  const r = route();
  const response = await r.POST(
    r.request({
      imageUrl: "data:image/png;base64,AA==",
      caption: "图1",
      technicalSolution: "控制器连接传感器",
    }),
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.pass, true);
  assert.equal(body.review.status, "failed");
  assert.equal(r.calls.format, 1);
  assert.equal(r.calls.review, 0);
});
test("invalid API input is rejected before any visual model call", async () => {
  const r = route();
  const response = await r.POST(r.request({ imageUrl: 42 }));
  assert.equal(response.status, 400);
  assert.equal(r.calls.format, 0);
  assert.equal(r.calls.review, 0);
});

test("internal format and review fields are never returned as user explanations", async () => {
  const s = service([
    {
      isWhiteBackground: true,
      isBlackLines: false,
      isLineDrawing: false,
      reason: "格式检测中，isBlackLines为false，不符合isLineDrawing标准。",
      review: {
        status: "warning",
        summary: "reviewRequested=true",
        detectedLabels: ["1"],
        issues: ["truncated=true"],
      },
    },
  ]);
  const result = await s.detectImageProperties({
    imageUrl: "fixture",
    caption: "图1",
    technicalSolution: "方案",
  });
  assert.equal(result.pass, false);
  assert.match(result.reason, /黑色/);
  assert.doesNotMatch(
    JSON.stringify([
      result.reason,
      result.review.summary,
      result.review.issues,
    ]),
    /isBlackLines|isLineDrawing|reviewRequested|truncated|true|false/,
  );
  assert.equal(result.review.status, "warning");
  assert.equal(result.review.detectedLabels[0], "1");
  assert.equal(s.messages.length, 1);
});
test("normal observations remain visible and historical internal text uses safe fallback", () => {
  const {
    imageDetectionFeedback,
  } = require("../../src/modules/disclosure/domain/image-detection-feedback.ts");
  const text = "图中使用蓝色和橙色线条，请改为黑色。";
  assert.equal(imageDetectionFeedback(text), text);
  assert.doesNotMatch(
    imageDetectionFeedback("isBlackLines为false"),
    /isBlackLines|false/,
  );
});
