require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { z } = require("zod");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    filename,
  );
const { initialState, MAX_DISCLOSURE_IMAGES, stateSchema, commandSchema, modelResultSchema } = require("../../src/modules/disclosure/contracts.ts");
const taskId = "11111111-1111-4111-8111-111111111111";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jx6kAAAAASUVORK5CYII=",
  "base64",
);
function uploadRoute(state, imageFormat = {}, material = {}) {
  const calls = { parse: 0, detect: 0, assets: 0, execute: 0 };
  const deferred=[];
  let job=null;
  const filename =
    require.resolve("../../app/api/agent/disclosures/[id]/upload/route.ts");
  delete require.cache[filename];
  const task = {
    id: taskId,
    state,
    version: 2,
    status: "idle",
    lastOperationId: null,
  };
  const original = Module._load;
  Module._load = function (name, ...args) {
    if(name==='next/server') return {after:action=>deferred.push(action)};
    if(name==='@/modules/disclosure/server/staged-material') return {
      readNativeMaterial:async()=>material.nativeText||'',
      updateMaterialProgress:async(_r,_t,_id,progress)=>{if(job)job.progress={...job.progress,...progress};},
      materialJob:async()=>job,
      saveMaterialJob:async(_r,_t,file_name,data,targets)=>{job={id:crypto.randomUUID(),file_name,data,status:'pending',progress:targets?{phase:'extract',targets}:{}};return job.id;},
      claimMaterialJob:async()=>{if(!job || job.status==='running'||job.status==='done') return null;job.status='running';return job;},
      finishMaterialJob:async(_r,_t,_id,error,warnings)=>{job.status=error?'failed':'done';job.error=error;job.warnings=warnings;},
      readBasicMaterial:async()=>{calls.basic=(calls.basic||0)+1;return '发明名称：温度控制装置';},
      importPreparedMaterial:async(_owner,_id,command,basic,_replaceFrom,targets)=>{
        if(targets) calls.targets=targets;
        if(basic) {calls.basicCommand=command;return task;}
        if(command.source.id.endsWith(':text')) {calls.textSavedBeforeVisual=calls.parse===0;task.state.sections.technicalSolution=command.source.text;}
        calls.execute++;calls.command=command;return task;
      },
    };
    if (name === "@/modules/disclosure/server/material-parser")
      return {
        withWritingExtractionPolicy:async(_progress,action)=>action(),
        extractDisclosureWritingMaterial: async () => {
          calls.parse++;
          if(material.failParse) throw new Error('第 4 页图片模型响应超时');
          return { text: material.text || "传感器采集温度，控制器输出信号并调节水泵转速。", tables: material.tables || [] };
        },
        extractPdfDisclosureUpload: async (_buffer, limit) => {
          calls.parse++;
          return {
            text: material.text || "传感器采集温度，控制器输出信号并调节水泵转速。",
            tables: material.tables || [],
            images: (material.pdfImages || []).slice(0, limit),
            warnings: material.pdfWarnings || [],
          };
        },
        extractDocxImages: () => material.images || [],
      };
    if (name === "@/modules/disclosure/server/services/disclosure-parse/legacy-doc-assets")
      return { extractLegacyDocAssets: async () => ({ images: material.docImages || [], warnings: material.docWarnings || [] }) };
    if (name === "@/modules/disclosure/server/services/image-detection/service")
      return {
        detectImageProperties: async () => {
          calls.detect++;
          return {
            isWhiteBackground: true,
            isBlackLines: true,
            isLineDrawing: true,
            reason: "通过",
            ...imageFormat,
          };
        },
      };
    if (name === "@/modules/conversations/server/anonymous-session")
      return { getAnonymousResourceId: async () => "test-resource" };
    if (name === "@/modules/disclosure/server/task-service")
      return {
        getDisclosureTask: async () => task,
        getDisclosureAsset:async()=>material.existingAssetData?{data:material.existingAssetData,mime:'image/png'}:null,
        putDisclosureAsset: async () => {
          calls.assets++;
        },
      };
    if (name === "@/modules/disclosure/server/runtime")
      return {
        executeDisclosure: async (_owner, _id, command) => {
          calls.execute++;
          calls.command = command;
          return task;
        },
      };
    if (name === "@/modules/disclosure/server/http")
      return {
        uuid: z.string().uuid(),
        disclosureError: (error) =>
          Response.json({ error: error.message }, { status: 500 }),
      };
    return original.call(this, name, ...args);
  };
  try {
    const route=require(filename);
    return {...route,calls,deferred,initialPOST:route.POST,POST:async(...args)=>{
      const response=await route.POST(...args);
      if(response.ok && deferred.length) {
        while(deferred.length) await deferred.shift()();
        if(job?.error) return Response.json({error:job.error},{status:500});
        return Response.json({task,imageWarnings:job?.warnings||[]});
      }
      return response;
    }};
  } finally {
    Module._load = original;
  }
}
function request(name = "test.docx", content, caption, targets) {
  const form = new FormData();
  form.set(
    "file",
    new File(
      [
        content ??
          (name.endsWith(".png") || name.endsWith(".jpeg")
            ? png
            : "synthetic document"),
      ],
      name,
      {
        type: name.endsWith(".png")
          ? "image/png"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ),
  );
  form.set("baseVersion", "2");
  form.set("operationId", crypto.randomUUID());
  if (caption !== undefined) form.set("caption",caption);
  for(const target of targets || []) form.append("targets",target);
  return new Request(
    "http://localhost/api/agent/disclosures/" + taskId + "/upload",
    { method: "POST", body: form },
  );
}
const context = { params: Promise.resolve({ id: taskId }) };
test('按范围上传不提前写入基本信息，失败重试保持同一范围且不导入未勾选的附图',async()=>{
  const material={failParse:true,nativeText:'正常的原生正文'.repeat(40),images:[{name:'附图.png',data:png,mime:'image/png'}]};
  const route=uploadRoute(initialState(),{},material);
  const targets=['inventionName','techBackground'];
  const response=await route.initialPOST(request('材料.docx',undefined,undefined,targets),context);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).materialJob.progress.targets,targets);
  assert.equal(route.calls.basic,undefined);
  await route.deferred.shift()();
  const status=async()=>(await (await route.GET(new Request('http://localhost/status'),context)).json()).materialJob;
  assert.equal((await status()).status,'failed');
  assert.equal(route.calls.execute,0);
  material.failParse=false;
  await route.PATCH(new Request('http://localhost/status',{method:'PATCH'}),context);
  await route.deferred.shift()();
  const done=await status();
  assert.equal(done.status,'done');
  assert.deepEqual(done.progress.targets,targets);
  assert.deepEqual(route.calls.targets,targets);
  assert.equal(route.calls.execute,1);
  assert.equal(route.calls.assets,0);
});
test('只提取 DOCX 附图时无需正文，不读取或回填文字',async()=>{
  const material={failParse:true,images:[{name:'附图.png',data:png,mime:'image/png'}]};
  const route=uploadRoute(initialState(),{},material);
  const response=await route.POST(request('附图.docx',undefined,undefined,['images']),context);
  assert.equal(response.status,200);
  assert.equal(route.calls.parse,0);
  assert.equal(route.calls.assets,1);
  assert.deepEqual(route.calls.targets,['images']);
  assert.equal(route.calls.command.source.text,'');
});
test('拒绝空值、无效或重复提取项',async()=>{
  for(const targets of [[''],['unknown'],['technicalSolution','technicalSolution']]){
    const route=uploadRoute(initialState());
    const response=await route.initialPOST(request('材料.docx',undefined,undefined,targets),context);
    assert.equal(response.status,400);
    assert.equal(route.deferred.length,0);
  }
});
test('重新提取附件跳过相同的已保存图片，只补入遗漏附图',async()=>{
 const state=initialState();state.writingStep=0;state.images=[{id:crypto.randomUUID(),name:'附图1.png',caption:'原图名',detection:'pending',reason:''}];
 const route=uploadRoute(state,{}, {existingAssetData:png,images:[{name:'附图1.png',data:png,mime:'image/png'},{name:'附图2.png',data:png,mime:'image/png'}]});
 const response=await route.POST(request(),context);
 assert.equal(response.status,200);
 assert.equal(route.calls.command.images.length,1);
 assert.equal(route.calls.command.images[0].name,'附图2.png');
});
test('初次上传先返回基本信息，完整解析延后；失败可使用服务端附件重试',async()=>{
  const material={failParse:true};
  const route=uploadRoute(initialState(),{},material);
  const response=await route.initialPOST(request(),context);
  assert.equal(response.status,200);
  assert.equal(route.calls.basic,1);
  assert.equal(route.calls.parse,0);
  assert.equal(route.calls.execute,0);
  assert.equal((await response.json()).materialJob.status,'pending');
  await route.deferred.shift()();
  const failed=await (await route.GET(new Request('http://localhost/status'),context)).json();
  assert.equal(failed.materialJob.status,'failed');
  assert.match(failed.materialJob.error,/第 4 页/);
  material.failParse=false;
  await route.PATCH(new Request('http://localhost/status',{method:'PATCH'}),context);
  await route.deferred.shift()();
  const completed=await (await route.GET(new Request('http://localhost/status'),context)).json();
  assert.equal(completed.materialJob.status,'done');
  assert.equal(route.calls.basic,1);
  assert.equal(route.calls.execute,1);
});
test('图示阶段失败前正文已经独立保存，失败不清空正文',async()=>{
 const nativeText='温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。'.repeat(4);
 const route=uploadRoute(initialState(),{},{nativeText,failParse:true});
 const response=await route.initialPOST(request(),context);
 assert.equal(response.status,200);
 await route.deferred.shift()();
 assert.equal(route.calls.textSavedBeforeVisual,true);
 assert.equal(route.calls.execute,1);
 const data=await (await route.GET(new Request('http://localhost/status'),context)).json();
 assert.equal(data.materialJob.status,'failed');
 assert.match(data.materialJob.error,/第 4 页/);
 assert.equal(data.materialJob.progress.phase,'visual');
});
test("导入超过十张附图，满额草稿仍可保存图名和图检结果", async () => {
 const pictures = Array.from({ length: MAX_DISCLOSURE_IMAGES }, (_, index) => ({
  name: `附图${index + 1}.png`, mime: "image/png", data: png, caption: `结构示意${index + 1}`,
 }));
 for (const [file, material] of [
  ["test.docx", { images: pictures }],
  ["test.doc", { docImages: pictures }],
  ["test.pdf", { pdfImages: pictures }],
 ]) {
  const state = initialState();
  const route = uploadRoute(state, {}, material);
  const response = await route.POST(request(file), context);
  assert.equal(response.status, 200);
  assert.equal(route.calls.assets, pictures.length);
  state.images = route.calls.command.images;
  assert.equal(stateSchema.parse(state).images.at(-1).name, pictures.at(-1).name);
  const captions = state.images.map(({ id, caption }) => ({ id, caption }));
  assert.equal(commandSchema.parse({
   operationId: crypto.randomUUID(), baseVersion: 2, action: "save-step", captions,
  }).captions.length, pictures.length);
  assert.equal(modelResultSchema.parse({
   reply: "检测完成", facts: [], questions: [], patches: [], issues: [],
   imageChecks: state.images.map(({ id }) => ({ id, detection: "passed", reason: "" })),
  }).imageChecks.length, pictures.length);
 }
});

test("文档附图超出剩余名额时保留正文并提示", async () => {
 const state = initialState();
 state.images = Array.from({ length: MAX_DISCLOSURE_IMAGES - 1 }, () => ({
  id: crypto.randomUUID(), name: "已有.png", caption: "", detection: "pending", reason: "",
 }));
 const images = [1, 2].map(number => ({ name: `新图${number}.png`, data: png, mime: "image/png" }));
 const route = uploadRoute(state, {}, { images });
 const response = await route.POST(request(), context);
 assert.equal(response.status, 200);
 assert.ok(route.calls.command.source.text.trim());
 assert.equal(route.calls.assets, 1);
 assert.match((await response.json()).imageWarnings.join("\n"), /本次有 1 张超出/);
});
test("DOC 上传导入可读取图片并返回绘图限制提示", async () => {
 const state=initialState(); state.writingStep=0;
 const route=uploadRoute(state, {}, {docImages:[{name:"DOC内嵌图像1",data:png}],docWarnings:["原生绘制形状需单独提供"]});
 const response=await route.POST(request("test.doc"), context);
 assert.equal(response.status,200);
 assert.equal(route.calls.assets,1);
 assert.equal(route.calls.command.images.length,1);
 assert.deepEqual((await response.json()).imageWarnings,["原生绘制形状需单独提供"]);
});
test("DOC 图题编号完整时自动填名并提示核对，不完整或冲突时留空", async () => {
 for (const [text, expected] of [
  ["图1:系统组成\n图2:监测流程", ["系统组成", "监测流程"]],
  ["图1:系统组成", ["", ""]],
  ["图1:系统组成\n图1:另一名称", ["", ""]],
 ]) {
  const state=initialState(); state.writingStep=0;
  const route=uploadRoute(state, {}, {text,docImages:[{name:"DOC内嵌图像1",data:png},{name:"DOC内嵌图像2",data:png}]});
  const response=await route.POST(request("test.doc"),context);
  assert.equal(response.status,200);
  assert.deepEqual(route.calls.command.images.map(image=>image.caption),expected);
  assert.equal((await response.json()).imageWarnings.some(item=>item.includes("顺序推测")), !!expected[0]);
 }
});
test("文档内嵌附图沿用提取到的正文图名，没有图名保持为空",async()=>{
 const state=initialState();state.writingStep=0;
 const route=uploadRoute(state,{}, {images:[{name:"DOCX内嵌附图1.png",mime:"image/png",data:png,caption:"系统结构图"},{name:"DOCX内嵌附图2.png",mime:"image/png",data:png,caption:""}]});
 assert.equal((await route.POST(request(),context)).status,200);
 assert.deepEqual(route.calls.command.images.map(image=>image.caption),["系统结构图",""]);
});
test("PDF 上传保存已提取附图、图名和原图号，个别附图提取失败时仍导入正文", async () => {
  const state = initialState();
  state.writingStep = 0;
  const route = uploadRoute(state, {}, {
    pdfImages: [{ name: "PDF附图-第3页-1.png", data: png, mime: "image/png", caption: "系统结构图", sourceFigureNumber: 2 }],
    pdfWarnings: ["PDF 第 2 页未提取到独立附图，请在技术方案中补传该页附图。"],
  });
  const response = await route.POST(request("test.pdf"), context);
  assert.equal(response.status, 200);
  assert.equal(route.calls.assets, 1);
  assert.equal(route.calls.command.images[0].sourceFigureNumber, 2);
  assert.equal(route.calls.command.images[0].caption, "系统结构图");
  assert.equal(route.calls.command.images[0].detection, "pending");
  assert.match((await response.json()).imageWarnings[0], /第 2 页未提取/);
  assert.equal(route.calls.detect, 0);
});
test("第三步上传图片优先使用用户名称，否则查找正文图名，无依据不使用文件名",async()=>{
 for(const [body,inputCaption,expected] of [["图1 控制流程图",undefined,"控制流程图"],["图1 控制流程图","图1 自定义流程图","自定义流程图"],["如图1所示进行控制。",undefined,""]]) {
  const state=initialState();state.writingStep=2;state.sources=[{id:"source",label:"交底书.docx",text:body}];
  const route=uploadRoute(state);
  assert.equal((await route.POST(request("image.png",undefined,inputCaption),context)).status,200);
  assert.equal(route.calls.command.image.caption,expected);
 }
});
test("上传图片保留待检测状态，不自动调用视觉检测",async()=>{
 for(const imageType of ["flowchart","engineering"]){
  const state=initialState();state.writingStep=2;
  const route=uploadRoute(state,{imageType,isWhiteBackground:false,isBlackLines:false,isLineDrawing:true});
  const response=await route.POST(request("diagram.png"),context);
  assert.equal(response.status,200);assert.equal(route.calls.command.image.detection,"pending");assert.equal(route.calls.detect,0);
 }
});

test("第一步上传材料，背景及方案步骤可上传图片，其他步骤拒绝上传", async () => {
  for (const name of ["test.docx", "test.pdf", "test.png", "test.jpeg"]) {
    for (let step = 0; step <= 4; step++) {
      const state = initialState();
      state.writingStep = step;
      const route = uploadRoute(state),
        req = request(name);
      const response = await route.POST(req, context);
      if (step === 0 || ([1, 2].includes(step) && /\.(png|jpeg)$/.test(name))) {
        assert.equal(response.status, 200);
        assert.equal(route.calls.execute, 1);
        if ([1, 2].includes(step)) {
          assert.equal(route.calls.parse, 0);
          assert.equal(route.calls.assets, 1);
          assert.equal(route.calls.detect, 0);
        }
      } else {
        assert.equal(response.status, 409);
        assert.match((await response.json()).error, /基本信息步骤上传/);
        assert.equal(req.bodyUsed, [1, 2].includes(step));
        assert.deepEqual(route.calls, {
          parse: 0,
          detect: 0,
          assets: 0,
          execute: 0,
        });
      }
    }
  }
});

test("技术图片必须是真实图片，不能通过改文件扩展名绕过文档上传限制", async () => {
  const state = initialState();
  state.writingStep = 2;
  const route = uploadRoute(state);
  const response = await route.POST(
    request("fake.png", "not an image"),
    context,
  );
  assert.equal(response.status, 400);
  assert.deepEqual(route.calls, { parse: 0, detect: 0, assets: 0, execute: 0 });
});

test("没有步骤编号的旧草稿沿用界面进度，不能绕过上传限制", async () => {
  for (const section of [
    "techBackground",
    "technicalSolution",
    "beneficialEffects",
  ]) {
    const state = initialState();
    delete state.writingStep;
    state.sections[section] = "已有用户内容";
    if (section === "beneficialEffects")
      state.sections.protectionPoints = "已有保护点";
    const route = uploadRoute(state);
    const response = await route.POST(request(), context);
    assert.equal(response.status, 409);
    assert.equal(route.calls.execute, 0);
  }
  const empty = uploadRoute(initialState());
  assert.equal((await empty.POST(request(), context)).status, 200);
});

test("返回基本信息步骤后可以上传，保留已有章节内容", async () => {
  const state = initialState();
  state.writingStep = 0;
  state.sections.technicalSolution =
    "传感器采集温度，控制器输出信号并调节水泵转速。";
  const before = structuredClone(state);
  const route = uploadRoute(state);
  assert.equal((await route.POST(request(), context)).status, 200);
  assert.deepEqual(state, before);
});

test("历史背景与方案步骤均可上传图片", async () => {
  for (const [legacyStep, allowed] of [
    [1, true],
    [2, true],
  ]) {
    const state = initialState();
    delete state.writingFlowVersion;
    state.writingStep = legacyStep;
    const route = uploadRoute(state);
    assert.equal(
      (await route.POST(request("test.png"), context)).status,
      allowed ? 200 : 409,
    );
    assert.equal(route.calls.execute, allowed ? 1 : 0);
  }
});
