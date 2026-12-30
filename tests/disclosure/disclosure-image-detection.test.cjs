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
            invoke: async (input, { signal }) => {
              messages.push(steps[0](input));
              // 未特别指定类型的旧测试样例均表示工程结构图。
              const next = responses.shift();
              if (next instanceof Error) throw next;
              const response = typeof next === "function" ? await next(signal) : next;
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
function route(failure) {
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
          if (failure) throw failure;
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

function visionSettings(t, settings = {}) {
  for (const [key, value] of Object.entries({
    AI_RUNTIME_PROFILE: "standard", AI_VISION_TIMEOUT_MS: "100",
    AI_VISION_RETRY_TIMEOUT_MS: "500", AI_DISCLOSURE_TIMEOUT_MS: "5000",
    ...settings,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}
const validImage = {
  isWhiteBackground: true, isBlackLines: true, isLineDrawing: true,
  reason: "线条清晰", review: { status: "passed", summary: "图文一致", detectedLabels: ["A1"], issues: [] },
};
const imageInput = { imageUrl: "data:image/png;base64,AA==", caption: "图1", technicalSolution: "A1 为温度开关。" };

test("真实视觉 SDK 收到 504 后只补做一次，保留图片且使用快速视觉参数", async t => {
  visionSettings(t, {
    OPENAI_VISION_MODEL: "qwen3.6", OPENAI_VISION_URL: "http://vision.invalid/v1", OPENAI_VISION_API_KEY: "fixture",
    AI_VISION_TIMEOUT_MS: "2000", AI_VISION_RETRY_TIMEOUT_MS: "2500",
    QWEN_THINKING_MODE: "auto", QWEN_THINKING_PARAMETER: "chat_template_kwargs",
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "http://vision.invalid/v1/chat/completions");
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length === 1) return Response.json({ error: { message: "gateway timeout" } }, { status: 504 });
    return Response.json({
      id: "fixture", object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ ...validImage, imageType: "engineering" }) }, finish_reason: "stop" }],
    });
  });
  const { detectImageProperties } = require("../../src/modules/disclosure/server/services/image-detection/service.ts");
  const result = await detectImageProperties(imageInput);
  assert.equal(result.pass, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].messages[1], requests[1].messages[1]);
  assert.match(requests[1].messages[0].content, /重新检测/);
  assert.equal(requests[0].chat_template_kwargs.enable_thinking, false);
});

test("视觉调用卡住时中止首轮，仅补做一次，沿用原图与技术方案并采用补做结果", async t => {
  visionSettings(t);
  let signal;
  const s = service([first => { signal = first; return new Promise(() => {}); }, validImage]);
  const result = await s.detectImageProperties(imageInput);
  assert.equal(signal.aborted, true);
  assert.equal(s.messages.length, 2);
  assert.deepEqual(s.messages[0][1].content, s.messages[1][1].content);
  assert.match(s.messages[1][0].content, /重新检测/);
  assert.equal(s.configurations.at(-1).timeout, 500);
  assert.ok(s.configurations.every(config => config.maxRetries === 0));
  assert.equal(result.review.detectedLabels[0], "A1");
  assert.equal(result.pass, true);
});

test("限流、连接错误与无效格式可恢复，认证失败和超出上传大小不重试、不返回原文", async t => {
  visionSettings(t);
  for (const failure of [Object.assign(new Error(), { status: 429 }), new Error("ECONNRESET"), {}]) {
    const s = service([failure, validImage]);
    assert.equal((await s.detectImageProperties(imageInput)).pass, true);
    assert.equal(s.messages.length, 2);
  }
  for (const [status, message] of [[401, /认证或权限/], [413, /压缩图片/]]) {
    const s = service([Object.assign(new Error("sensitive-source"), { status }), validImage]);
    await assert.rejects(s.detectImageProperties(imageInput), error => {
      assert.equal(error.name, "ImageDetectionError");
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /sensitive-source/);
      return true;
    });
    assert.equal(s.messages.length, 1);
  }
});

test("连续超时通过图片 API 返回可操作的提示，慢速部署不重复发送超时任务", async t => {
  visionSettings(t);
  const timeout = new Error("request timed out: sensitive-source");
  for (const [profile, expected] of [["standard", 2], ["slow", 1]]) {
    process.env.AI_RUNTIME_PROFILE = profile;
    const s = service([timeout, timeout, validImage]);
    const failure = await s.detectImageProperties(imageInput).catch(error => error);
    assert.equal(s.messages.length, expected);
    const api = route(failure);
    const response = await api.POST(api.request(imageInput));
    assert.equal(response.status, 504);
    const body = await response.json();
    assert.match(body.error, /响应超时.*重试/);
    assert.doesNotMatch(body.error, /sensitive-source/);
  }
});

test("视觉排队不消耗单次模型时限，独立图片不继承检索准备时限", async t => {
  visionSettings(t, { AI_VISION_MAX_CONCURRENT: "1", SEARCH_PREPARATION_TIMEOUT_MS: "100" });
  const { withVisionCapacity } = require("../../src/infrastructure/ai/model-concurrency.ts");
  const s = service([validImage]);
  const other = withVisionCapacity(new AbortController().signal, () => new Promise(resolve => setTimeout(resolve, 150)));
  const result = await s.detectImageProperties(imageInput);
  await other;
  assert.equal(result.pass, true);
  assert.equal(s.messages.length, 1);
  assert.doesNotMatch(s.messages[0][0].content, /本次为重新检测/);
});

test("同批图片共用截止时间，保留已成功的结果，排队过期和用户取消均不发起新调用", async t => {
  visionSettings(t, { AI_VISION_MAX_CONCURRENT: "1", AI_VISION_TIMEOUT_MS: "1000", AI_DISCLOSURE_TIMEOUT_MS: "200" });
  const { withImageDetectionBudget } = require("../../src/modules/disclosure/server/services/image-detection/attempt.ts");
  const { runCancellableOperation } = require("../../src/infrastructure/operations/cancellation.ts");
  const s = service([validImage, () => new Promise(() => {}), validImage]);
  await withImageDetectionBudget(async () => {
    const first = await s.detectImageProperties(imageInput);
    await Promise.all([
      assert.rejects(s.detectImageProperties(imageInput), /响应超时/),
      assert.rejects(s.detectImageProperties(imageInput), /排队超时/),
    ]);
    assert.equal(first.pass, true);
    assert.equal(s.messages.length, 2);
  });
  const controller = new AbortController();
  const cancelled = service([() => { controller.abort(); return new Promise(() => {}); }, validImage]);
  await assert.rejects(runCancellableOperation("test", "cancel-image", () =>
    cancelled.detectImageProperties(imageInput), { signal: controller.signal }), { name: "OperationCancelledError" });
  assert.equal(cancelled.messages.length, 1);
  assert.equal((await s.detectImageProperties(imageInput)).pass, true);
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

test("实际送检副本收到 413 时改用较小图和相关正文，原图不变且保留覆盖范围提示", async t => {
  visionSettings(t,{OPENAI_VISION_MODEL:"qwen3.6",OPENAI_VISION_URL:"http://vision.invalid/v1",OPENAI_VISION_API_KEY:"fixture",AI_VISION_TIMEOUT_MS:"2500",AI_VISION_RETRY_TIMEOUT_MS:"2500"});
  const sharp = require("sharp");
  const data = await sharp({create:{width:3000,height:1600,channels:3,background:"white"}})
    .composite([{input:{create:{width:2300,height:950,channels:3,background:"black"}}}]).png().toBuffer();
  const base64=data.toString("base64"),requests=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    const body=JSON.parse(init.body);
    const [details,image]=body.messages[1].content;
    const meta=await sharp(Buffer.from(image.image_url.url.split(",")[1],"base64")).metadata();
    requests.push({meta,details:JSON.parse(details.text)});
    if(requests.length===1)return Response.json({error:{message:"too large"}},{status:413});
    return Response.json({id:"fixture",object:"chat.completion",created:0,model:body.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify({...validImage,imageType:"engineering"})},finish_reason:"stop"}]});
  });
  const stats={queueMs:0,attempts:0};
  const result=await require("../../src/modules/disclosure/server/services/image-detection/service.ts").detectImageProperties({
    imageUrl:"",original:{base64,mime:"image/png"},technicalSolution:"甲".repeat(7200)+"参见图3，控制器连接温度开关。",caption:"图3",stats
  });
  assert.equal(data.toString("base64"),base64);
  assert.equal(requests.length,2);
  assert.ok(requests[1].meta.width<requests[0].meta.width);
  assert.ok(requests[1].details.technicalSolution.length<=4000);
  assert.match(requests[1].details.technicalSolution,/温度开关/);
  assert.equal(result.review.status,"warning");
  assert.equal(stats.retryReason,"图片过大");
  assert.equal(stats.attempts,2);
});
