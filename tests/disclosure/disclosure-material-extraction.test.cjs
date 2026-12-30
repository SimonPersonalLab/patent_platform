require("../helpers/register.cjs");
// 原生 Schema 路径仍需覆盖；自动 JSON 协议见 structured-output-model-matrix。
process.env.AI_VISION_STRUCTURED_OUTPUT_MODE = "json_schema";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const AdmZip = require("adm-zip");
const mammoth = require("mammoth");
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
const {
  initialState,
  modelResultSchema,
} = require("../../src/modules/disclosure/contracts.ts");
const {
  extractDisclosureSections,
  alignMaterialQuotes,
} = require("../../src/modules/disclosure/domain/material-sections.ts");
const {
  applyExtractedUserSolution,
  getUserTechnicalSolution,
  isTechnicalSolutionPolish,
} = require("../../src/modules/disclosure/domain/technical-solution-policy.ts");
const {
  normalizePatentSpecification,
} = require("../../src/modules/disclosure/domain/patent-specification.ts");
const {
  applyModelResult,
} = require("../../src/modules/disclosure/domain/quality.ts");
const {
  saveDisclosureWritingStep,
} = require("../../src/modules/disclosure/domain/writing-flow.ts");
const background = "现有电池预热采用固定功率，低温下预热时间较长。";
test('逐页文本没有额外分页标记时，首个专利页脚不能截掉后续说明书',()=>{
 const pages=[
  '专利文献\n(12) 实用新型专利\n(54) 电池冷却装置\n权利要求书\n1.一种电池冷却装置，包括控制器和水泵。\nCN224000001U 权利要求书 1/1页',
  '电池冷却装置\n技术领域\n[0001] 本实用新型涉及电池热管理。\n背景技术\n[0002] 现有水泵固定转速运行，无法适应电池温度变化。\nCN224000001U 说明书 1/2页',
  '具体实施方式\n[0003] 温度传感器采集电池温度，控制器根据采集温度调节水泵转速，冷却液流经液冷板。\n[0004] 控制器连接显示模块，并将温度信息显示于显示模块。\nCN224000001U 说明书 2/2页',
 ];
 for(const joiner of ['\n','\n-- 1 of 3 --\n']) {
  const text=normalizePatentSpecification(pages.join(joiner));
  assert.match(text,/现有水泵固定转速/);
  assert.match(text,/控制器连接显示模块/);
  const state=initialState();state.sources=[{id:'source-footer',label:'专利.pdf',text}];
  const result=extractDisclosureSections(state);
  assert.ok(result.patches.find(p=>p.section==='techBackground')?.content.includes('现有水泵固定转速'));
  assert.ok(applyExtractedUserSolution(state,result).sections.technicalSolution.includes('控制器连接显示模块'));
 }
});
test('专利长章节超过40个连续编号段落仍完整提取，不丢弃整章',()=>{
 const paragraphs=Array.from({length:55},(_,index)=>`[${String(index+3).padStart(4,'0')}] 控制器采集第${index+1}路温度传感器信号，并根据温度调整对应水泵的转速。`);
 const text=['专利文献','(12) 发明专利','(54) 电池温度控制装置','技术领域','[0001] 本发明涉及电池热管理。','背景技术','[0002] 固定流量难以满足温度变化。','具体实施方式',...paragraphs].join('\n');
 const state=initialState();state.sources=[{id:'source-long',label:'专利.pdf',text}];
 const result=extractDisclosureSections(state);
 assert.ok(result.technicalSolutionQuotes.length<=40);
 const imported=applyExtractedUserSolution(state,result).sections.technicalSolution;
 for(let index=1;index<=55;index++) assert.ok(imported.includes(`第${index}路温度传感器`));
 assert.ok(!result.issues.some(issue=>issue.section==='technicalSolution'));
});
const solution =
  "S1：通过 NTC 温度传感器实时采集表面温度 T1、中心温度 T2 和环境温度 T0，计算温度梯度 ΔT=T2-T1。\n\nS2：当 T0<5℃ 且 SOC<80% 时进入预热模式。\n\nS3：当 T2<-10℃ 时采用 0.1C 脉冲充电，占空比30%，PTC功率为1kW；当 -10℃≤T2<0℃ 时采用0.2C，占空比50%。";
const effects = "通过分段调节电流和加热功率，缩短低温预热时间。";
const protection = "关键点在于利用电池温度梯度和充电状态调节预热功率。";
const paragraph = [
  background,
  solution.replace(/\n\n/g, ""),
  effects,
  protection,
].join("");
const sourceState = (text, label = "测试交底书.docx") => {
  const state = initialState();
  state.sources = [{ id: "upload", label, text }];
  return state;
};
const quote = (text) => [{ sourceId: "upload", quote: text }];
test("DOC 材料作为交底书原文参与章节识别", () => {
  const state = sourceState(`技术方案\n${solution}\n有益效果\n${effects}`, "技术交底书.doc");
  const extracted = extractDisclosureSections(state);
  assert.ok(extracted.technicalSolutionQuotes.some(item => item.quote.includes("NTC")));
});
test("专利 PDF 按原文整理章节和工作过程，折叠重复结构并保留不同限定", () => {
  const pdf = [
    "专利文献\n(12) 实用新型专利\n(54) 一种注塑模具",
    "1.一种注塑模具，包括固定板和顶针。\n2.根据权利要求1所述的注塑模具，固定板连接有三个顶针。\nCN123456789U 权利要求书 1/1 页\n2",
    [
      "一种注塑模具", "技术领域", "[0001] 本实用新型涉及注塑成型领域。",
      "背景技术", "[0002] 现有顶出结构容易在工件表面留下印痕。",
      "实用新型内容", "[0003] 所述固定板固定连接有三个顶针。",
      "[0004] 在快速顶出工况下，冷却水流量为1.5 L/min。",
      "[0005] 本实用新型提供了一种注塑模具，其具备的有益效果如下：",
      "[0006] 通过气流与顶针配合，减少表面印痕。",
      "有益效果", "[0007] 通过气流与顶针配合，减少表面印痕。",
      "附图说明", "[0008] 图1为注塑模具结构示意图。", "附图标记说明",
      "[0009] 1、固定板；2、顶针；3、进风管。",
      "具体实施方式", "[0010] 固定板1固定连接有三个顶针2。",
      "[0011] 本实用新型在使用时：先启动冷却系统。",
      "[0012] 冷却完成后，进风管3通入气流，固定板1带动顶\n针2顶出工件。",
      "[0013] 在常规顶出工况下，冷却水流量为1.5 L/min。",
      "CN123456789U 说明书 1/1 页", "3",
    ].join("\n"),
    "图1\nCN123456789U 说明书附图 1/1 页\n4",
  ].map((page, index) => `${page}\n\n-- ${index + 1} of 4 --`).join("\n");
  const state = sourceState(normalizePatentSpecification(pdf), "专利材料.pdf");
  const result = extractDisclosureSections(state);
  const chapters = Object.fromEntries(result.patches.map(item => [item.section, item.content]));
  const next = applyExtractedUserSolution(state, result);
  assert.equal(chapters.inventionName, "一种注塑模具");
  assert.equal(chapters.techBackground, "现有顶出结构容易在工件表面留下印痕。");
  assert.equal(chapters.beneficialEffects, "通过气流与顶针配合，减少表面印痕。");
  assert.ok(chapters.protectionPoints.endsWith("固定板连接有三个顶针。"));
  assert.equal(next.solutionBlocks.length, 1);
  assert.match(next.solutionBlocks[0].content, /\n本实用新型在使用时/);
  assert.equal(next.solutionBlocks[0].content, next.sections.technicalSolution);
  assert.equal(next.sections.technicalSolution, getUserTechnicalSolution(next));
  assert.match(next.sections.technicalSolution, /固定板1固定连接有三个顶针2/);
  assert.match(next.sections.technicalSolution, /快速顶出工况下，冷却水流量为1\.5 L\/min/);
  assert.match(next.sections.technicalSolution, /常规顶出工况下，冷却水流量为1\.5 L\/min/);
  assert.match(next.sections.technicalSolution, /带动顶针2顶出工件/);
  assert.doesNotMatch(next.sections.technicalSolution, /所述固定板|CN123456789U|图1|表面印痕/);
});
test("技术方案可精简连接词和分段，数值、条件和执行顺序仍须一致", () => {
  const original = "冷却水达到10℃之后，启动进风管。与此同时，顶针顶出工件。";
  assert.equal(isTechnicalSolutionPolish(original, "冷却水达到10℃之后，启动进风管。\n同时，顶针顶出工件。"), true);
  assert.equal(isTechnicalSolutionPolish(original, "冷却水达到12℃之后，启动进风管。\n同时，顶针顶出工件。"), false);
  assert.equal(isTechnicalSolutionPolish(original, "冷却水达到10℃之前，启动进风管。\n同时，顶针顶出工件。"), false);
});
test("表格备注及跨行说明不进入交底书各章节，保留原文与章节边界", () => {
  const text = `1.1技术领域\n[备注]填写所属技术领域。\t\n\n本发明涉及车辆安全监测。\n1.2 本发明的技术背景[备注]填写现有技术。\t\n\n现有车辆监测存在盲区。\n1.3 本发明的技术方案\n[备注]本部分需要详细提供\n请说明具体实现；\n请提供必要附图。\t\n\n${solution}\n1.5 本发明技术方案带来的有益效果\n[备注]说明积极效果。\t\n${effects}\n1.6 本发明的技术关键点和欲保护点是什么\n[备注]说明关键点。\t\n${protection}`;
  const extracted = extractDisclosureSections(sourceState(text, "材料.doc"));
  const bySection = Object.fromEntries(extracted.patches.map(item => [item.section, item.content]));
  assert.equal(bySection.technicalField, "本发明涉及车辆安全监测。");
  assert.equal(bySection.techBackground, "现有车辆监测存在盲区。");
  assert.equal(bySection.beneficialEffects, effects);
  assert.equal(bySection.protectionPoints, protection);
  assert.deepEqual(extracted.technicalSolutionQuotes.map(item => item.quote), [solution]);
});
const output = (extra = {}) => ({
  facts: [],
  questions: [],
  reply: "已提取",
  basicInfo: {
    inventionName: "",
    contactPerson: "",
    applicationType: "",
    technicalField: "",
  },
  technicalSolutionQuotes: [],
  chapterQuotes: {},
  ...extra,
});
const apply = (state, result) =>
  applyModelResult(state, modelResultSchema.parse(result), {
    action: "message",
    message: "已导入材料",
    operationId: crypto.randomUUID(),
    baseVersion: 0,
  });
function indexedResponse(value, messages) {
  if (value.technicalSolutionRanges || value.chapterRanges) return value;
  const input = JSON.parse(messages[1][1]);
  const fragments = input.fragments || [];
  const text = fragments.map((item) => item.text).join("");
  const ranges = (quotes = []) =>
    quotes.map((quote) => {
      const normalized = text.replace(/\s/g, "");
      const wanted = quote.quote.replace(/\s/g, "");
      const start = normalized.indexOf(wanted);
      if (quote.sourceId !== input.sourceId || start < 0)
        return { from: 999999, to: 999999 };
      let offset = 0;
      const selected = fragments.filter((fragment) => {
        const length = fragment.text.replace(/\s/g, "").length;
        const match = offset < start + wanted.length && offset + length > start;
        offset += length;
        return match;
      });
      return {
        from: selected[0]?.id || 999999,
        to: selected.at(-1)?.id || 999999,
      };
    });
  return {
    basicInfo: value.basicInfo,
    technicalSolutionRanges: ranges(value.technicalSolutionQuotes),
    chapterRanges: {
      techBackground: ranges(value.chapterQuotes?.techBackground),
      beneficialEffects: ranges(value.chapterQuotes?.beneficialEffects),
      protectionPoints: ranges(value.chapterQuotes?.protectionPoints),
    },
  };
}
function organizer(responses, sdk) {
  const filename =
    require.resolve("../../src/modules/disclosure/server/services/material-organization/service.ts");
  delete require.cache[filename];
  const calls = [];
  const original = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@/infrastructure/ai/task-model") return require("../helpers/task-model-mock.cjs")(Module._load("@langchain/openai"));
    if (name === "@langchain/openai" && sdk) return sdk;
    if (name === "@langchain/openai")
      return {
        ChatOpenAI: class {
          withStructuredOutput() {
            return {
              invoke: async (messages) => {
                calls.push(messages);
                const item = responses.shift();
                if (item instanceof Error) throw item;
                if (item === undefined)
                  throw new Error("Unexpected model call");
                if (typeof item === "function") return item(messages);
                return indexedResponse(item, messages);
              },
            };
          }
        },
      };
    if (name === "@langfuse/langchain") return { CallbackHandler: class {} };
    return original.call(this, name, ...args);
  };
  try {
    return { ...require(filename), calls };
  } finally {
    Module._load = original;
  }
}
const tableText = [
  "发明名称：动力电池分段预热方法",
  "联系人：张三",
  "申请类型：发明",
  "技术领域：电池热管理",
  "1.2 技术背景",
  background,
  "本发明",
  "1.3本发明的技术方案",
  solution,
  "1.4 本发明的有益效果",
  effects,
  "1.5 本发明的技术关键点和欲保护点",
  protection,
  "附图说明",
  "图1为控制流程图。",
].join("\n\n");

test("上传项目真实Word模板后，发明名称不吸收联系人、单位、电话和邮箱栏目",async()=>{
  const {generateDisclosureDocumentFromTemplate}=require("../../src/modules/disclosure/server/services/template-export/service.ts");
  const name="一种基于边缘节点的设备升级系统及方法";
  const buffer=await generateDisclosureDocumentFromTemplate({inventionName:name,contactPerson:"测试联系人甲",applicationType:"发明",technicalField:"设备通信",techBackground:background,technicalSolution:solution,beneficialEffects:effects,protectionPoints:protection});
  const text=(await mammoth.extractRawText({buffer})).value;
  const extracted=extractDisclosureSections(sourceState(text));
  assert.equal(extracted.patches.find(patch=>patch.section==="inventionName")?.content,name);
  assert.equal(extracted.patches.find(patch=>patch.section==="contactPerson")?.content,"测试联系人甲");
});
test("附件字段边界支持空白、全角斜杠、邮箱大小写和必填标记",()=>{
 const name="一种设备升级方法";
 const text=`发明名称（必填）：\n\n${name}\n\n发 明 联 系 人\n\n测试联系人甲\n\n所 属 单 位：测试技术单位\n\n电话／手机\n\n00000000000\n\nE－MAIL：test@example.invalid\n\n技术领域：通信`;
 const extracted=extractDisclosureSections(sourceState(text));
 assert.equal(extracted.patches.find(patch=>patch.section==="inventionName").content,name);
 assert.equal(extracted.patches.find(patch=>patch.section==="contactPerson").content,"测试联系人甲");
});
test("缺失发明名称时不借用联系人，合法多行标题和重复封面标题只提取一次",()=>{
 const missing=extractDisclosureSections(sourceState("发明名称\n\n发明联系人\n\n测试联系人甲\n\n所属单位\n\n测试单位"));
 assert.ok(!missing.patches.some(patch=>patch.section==="inventionName"));
 const name="一种基于边缘节点的\n设备升级系统及方法";
 const repeated=extractDisclosureSections(sourceState(`发明名称\n${name}\n发明联系人\n测试联系人甲\n发明名称\n${name}\n所属单位\n测试单位`));
 const patch=repeated.patches.find(patch=>patch.section==="inventionName");
 assert.equal(patch.content,name);assert.equal(patch.sourceQuotes.length,1);
});
test("即使模型返回的混合基本信息可在附件逐字回查，也不能写入发明名称",async()=>{
 const block="一种设备升级方法\n发明联系人\n测试联系人甲\n所属单位\n测试技术单位\n电话/手机\n00000000000\nE-mail\ntest@example.invalid";
 const state=sourceState(block+"\n"+paragraph);
 const tool=organizer([output({basicInfo:{inventionName:block,contactPerson:"测试联系人甲"},technicalSolutionQuotes:quote(solution.replace(/\n\n/g,""))})]);
 const next=apply(state,await tool.organizeDisclosureMaterials({state,instruction:"解析附件"}));
 assert.equal(next.sections.inventionName,"");assert.equal(next.sections.contactPerson,"测试联系人甲");
 assert.ok(next.sections.technicalSolution.includes("0.1C"));
});

test("编号、表格、分散步骤按原文提取，保留所有参数并截断附图说明", () => {
  const state = sourceState(tableText);
  const result = extractDisclosureSections(state);
  const next = apply(state, result);
  assert.equal(getUserTechnicalSolution(next), solution);
  assert.equal(next.sections.techBackground, background);
  assert.equal(next.sections.beneficialEffects, effects);
  assert.equal(next.sections.protectionPoints, protection);
  assert.equal(next.sections.inventionName, "动力电池分段预热方法");
  assert.equal(next.sections.contactPerson, "张三");
  assert.equal(next.sections.applicationType, "发明");
  assert.ok(!next.sections.technicalSolution.includes("图1"));
});

test("标准模板各栏目能可靠本地提取时直接返回，不重复请求模型", async () => {
  const state = sourceState(tableText);
  const tool = organizer([]);
  const result = await tool.organizeDisclosureMaterials({
    state,
    instruction: "解析",
  });
  assert.equal(tool.calls.length, 0);
  assert.equal(getUserTechnicalSolution(apply(state, result)), solution);
  assert.equal(apply(state, result).sections.beneficialEffects, effects);
});

test("无标题单段材料按语义分开提取，排版空白还原为真实原文，不重新撰写", async () => {
  const state = sourceState(paragraph);
  const rawSolution = solution.replace(/\n\n/g, "");
  const tool = organizer([
    output({
      technicalSolutionQuotes: quote(rawSolution.replace(/\s/g, "")),
      chapterQuotes: {
        techBackground: quote(background),
        beneficialEffects: quote(effects),
        protectionPoints: quote(protection),
      },
    }),
  ]);
  const result = await tool.organizeDisclosureMaterials({
    state,
    instruction: "解析上传材料",
  });
  const next = apply(state, result);
  assert.equal(getUserTechnicalSolution(next), rawSolution);
  assert.equal(next.sections.techBackground, background);
  assert.equal(next.sections.beneficialEffects, effects);
  assert.equal(next.sections.protectionPoints, protection);
  assert.equal(tool.calls.length, 1);
  assert.match(JSON.stringify(tool.calls[0]), /没有任何章节标题/);
});

test("长文档分段提取覆盖尾部，按原文顺序合并方案且不重复发送历史来源", async () => {
  const first = "传感器采集电池温度，控制器将温度与阈值比较。";
  const last = "温度超过阈值时，控制器输出信号并调节水泵转速。";
  const text = first + "\n" + "材料备注".repeat(3125) + "。\n" + last;
  const state = sourceState(text);
  state.sources.unshift({
    id: "old",
    label: "旧材料.docx",
    text: "不应重复发送的旧材料",
  });
  state.sources.push({ id: "upload", label: "用户补充", text: "已导入材料" });
  const tool = organizer([
    output({ technicalSolutionQuotes: quote(first) }),
    output({
      technicalSolutionQuotes: quote(last),
      chapterQuotes: { beneficialEffects: quote(effects) },
    }),
  ]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
  );
  assert.equal(tool.calls.length, 2);
  const sent = tool.calls.map((messages) => JSON.parse(messages[1][1]));
  assert.equal(
    sent
      .map((value) => value.fragments.map((item) => item.text).join(""))
      .join(""),
    text,
  );
  assert.ok(
    sent.every(
      (value) =>
        value.fragments.reduce((sum, item) => sum + item.text.length, 0) <=
        12000,
    ),
  );
  assert.ok(
    sent.every(
      (value) => !JSON.stringify(value).includes("不应重复发送的旧材料"),
    ),
  );
  assert.equal(getUserTechnicalSolution(next), first + "\n" + last);
  assert.equal(next.sections.beneficialEffects, "", "不接受不在原文中的效果");
});

test("模型超时只调用一次并返回可读原因，不再叠加一次完整请求", async () => {
  const state = sourceState(paragraph);
  const error = Object.assign(new Error("Request timed out"), {
    name: "APITimeoutError",
  });
  const tool = organizer([error]);
  await assert.rejects(
    tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
    /材料内容提取未完成：模型提取超时/,
  );
  assert.equal(tool.calls.length, 1);
  assert.equal(state.sections.technicalSolution, "");
});

test("分批超时不再拆小连环重试，保留成功分批并提示未完成", async () => {
  const first = "传感器采集电池温度，控制器比较温差并调节水泵转速。";
  const middle = "当温度超过阈值时，控制器打开阀门。";
  const last = "温度降低后，控制器关闭阀门。";
  const text =
    first +
    "甲".repeat(12000 - first.length - 1) +
    "。" +
    middle +
    "乙".repeat(2799) +
    "。" +
    last +
    "丙".repeat(599) +
    "。";
  const state = sourceState(text);
  const tool = organizer([
    output({ technicalSolutionQuotes: quote(first) }),
    Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    output({ technicalSolutionQuotes: quote(middle) }),
    output({ technicalSolutionQuotes: quote(last) }),
    output(),
  ]);
  const result = await tool.organizeDisclosureMaterials({
    state,
    instruction: "解析",
  });
  assert.equal(tool.calls.length, 2);
  const requests = tool.calls.map((messages) =>
    JSON.parse(messages[1][1])
      .fragments.map((item) => item.text)
      .join(""),
  );
  assert.equal(requests[0] + requests[1], text);
  assert.equal(getUserTechnicalSolution(apply(state, result)), first);
  assert.ok(result.issues.some((issue) => /未完成.*超时/.test(issue.message)));
});

test("总时限仅剩十秒时不再重试，也不因小段重试无限延长等待", async () => {
  const originalNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    const state = sourceState(
      "传感器采集电池温度，控制器比较温差并调节水泵转速。" +
        "备注".repeat(1000),
    );
    const tool = organizer([
      () => {
        now = 80000;
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      },
    ]);
    await assert.rejects(
      tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
      /模型提取超时/,
    );
    assert.equal(tool.calls.length, 1);
  } finally {
    Date.now = originalNow;
  }
});

test("服务鉴权失败不拆段重试，避免重复无效请求", async () => {
  const state = sourceState(
    "传感器采集电池温度，控制器比较温差并调节水泵转速。" + "备注".repeat(1000),
  );
  const tool = organizer([
    Object.assign(new Error("unauthorized"), { status: 401 }),
  ]);
  await assert.rejects(
    tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
    /模型服务鉴权失败/,
  );
  assert.equal(tool.calls.length, 1);
});

test("HTTP400参数不兼容只调用一次，不作为格式错误集中重试", async () => {
  const state = sourceState(
    "温度传感器连接控制器，控制器比较温差并调节水泵转速。" +
      "备注".repeat(1000),
  );
  const tool = organizer([
    Object.assign(new Error("response_format unsupported"), { status: 400 }),
  ]);
  await assert.rejects(
    tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
    /接口拒绝请求参数/,
  );
  assert.equal(tool.calls.length, 1);
});

test("配置错误阻止后续排队分批继续调用，最多保留已经启动的两路请求", async () => {
  const state = sourceState("温度传感器连接控制器，控制器比较温差并调节水泵转速。" + "甲".repeat(40000));
  const tool = organizer([Object.assign(new Error("unsupported format"), { status: 400 }), Object.assign(new Error("unsupported format"), { status: 400 })]);
  await assert.rejects(tool.organizeDisclosureMaterials({ state, instruction: "解析" }), /接口拒绝请求参数/);
  assert.equal(tool.calls.length, 2);
});

test("多分批的错误摘要同时保留超时与格式错误，不用最后一个覆盖前因", async () => {
  const state = sourceState(
    "温度传感器连接控制器，控制器比较温差并调节水泵转速。" + "甲".repeat(13000),
  );
  const tool = organizer([
    Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    new SyntaxError("synthetic invalid JSON"),
  ]);
  await assert.rejects(
    tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
    (error) => {
      assert.match(error.message, /模型提取超时/);
      assert.match(error.message, /模型返回格式异常/);
      return true;
    },
  );
  assert.equal(tool.calls.length, 2);
});

test("分段只接受该段原文，旧材料或其他分段的真实内容也不能冒充本段提取结果", async () => {
  const first = "传感器采集电池温度，控制器比较温差并调节水泵转速。";
  const last = "通过阀门控制冷却液流量。";
  const state = sourceState(first + "\n" + "备注".repeat(6150) + "。" + last);
  state.sources.unshift({
    id: "old",
    label: "旧材料.docx",
    text: "汽车外壳设有加强筋。",
  });
  const tool = organizer([
    output({
      technicalSolutionQuotes: quote(first),
      chapterQuotes: {
        beneficialEffects: [{ sourceId: "old", quote: "汽车外壳设有加强筋。" }],
      },
    }),
    output({ technicalSolutionQuotes: quote(first) }),
  ]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
  );
  assert.equal(getUserTechnicalSolution(next), first);
  assert.equal(next.sections.beneficialEffects, "");
});

test("长材料部分分段失败时保留已核验原文，不用其他内容填补缺失章节", async () => {
  const first = "传感器采集电池温度，控制器比较温差并调节水泵转速。";
  const state = sourceState(
    first + "\n" + "备注".repeat(6150) + "。文档结尾。",
  );
  const tool = organizer([
    output({ technicalSolutionQuotes: quote(first) }),
    new Error("offline"),
  ]);
  const result = await tool.organizeDisclosureMaterials({
    state,
    instruction: "解析",
  });
  const next = apply(state, result);
  assert.equal(getUserTechnicalSolution(next), first);
  assert.equal(next.sections.techBackground, "");
  assert.equal(next.sections.beneficialEffects, "");
  assert.match(
    result.issues.at(-1).message,
    /部分材料.*未完成：模型服务连接失败/,
  );
});

test("某个基本信息或事实格式错误不会使有效的方案引文整批丢失", async () => {
  const state = sourceState(paragraph);
  const tool = organizer([
    output({
      basicInfo: { applicationType: "发明专利", contactPerson: "编造联系人" },
      facts: [{ text: "缺少来源" }],
      technicalSolutionQuotes: quote(solution.replace(/\n\n/g, "")),
    }),
  ]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "提取" }),
  );
  assert.ok(next.sections.technicalSolution.includes("0.1C"));
  assert.equal(next.sections.contactPerson, "");
  assert.equal(next.sections.applicationType, "");
  assert.equal(next.facts.length, 0);
});

test("清晰标题下的方案不按长度、词表或完整程度过滤，其他栏目不串段", async () => {
  for (const [title, body] of [
    ["技术方案与实施方式", "棘爪与棘轮啮合，限制卷筒反转。"],
    ["核心技术方案", "棘爪与棘轮的齿面相抵，棘轮随卷筒同向旋转，棘爪阻止卷筒反向旋转。"],
    ["本发明的技术方案", "石墨烯分散于环氧树脂中，经真空脱泡后浇注固化。"],
    ["具体实施方式", "棘爪啮合。"],
    ["核心技术方案与实施方式", "提高运行效率。"],
  ]) {
    const state = sourceState(tableText.replace("1.3本发明的技术方案", "1.3 " + title).replace(solution, body));
    const tool = organizer([]);
    const next = apply(state, await tool.organizeDisclosureMaterials({state, instruction: "提取"}));
    assert.equal(tool.calls.length, 0);
    assert.equal(getUserTechnicalSolution(next), body);
    assert.deepEqual(next.technicalSolutionQuotes, quote(body));
    assert.equal(next.sections.techBackground, background);
    assert.equal(next.sections.beneficialEffects, effects);
    assert.equal(next.sections.protectionPoints, protection);
    assert.doesNotMatch(next.messages.at(-1).text, /空泛|未找到/);
    assert.equal(next.questions.length, 0);
  }
});

test("无标题的短句漏提后仅补提一次，已识别的背景不被补提结果覆盖", async () => {
  const body = "棘爪与棘轮啮合。";
  const state = sourceState(background + "\n" + body);
  const tool = organizer([
    output({chapterQuotes: { techBackground: quote(background) }}),
    output({technicalSolutionQuotes: quote(body), chapterQuotes: {techBackground: quote(body)}}),
  ]);
  const next = apply(state, await tool.organizeDisclosureMaterials({ state, instruction: "解析" }));
  assert.equal(tool.calls.length, 2);
  assert.equal(getUserTechnicalSolution(next), body);
  assert.equal(next.sections.techBackground, background);
  const skipped = organizer([output()]);
  await skipped.organizeDisclosureMaterials({state, instruction: "只提取背景", sections: ["techBackground"]});
  assert.equal(skipped.calls.length, 1);
});

test("长文首次未提取到方案时按原分段补提，尾部的专业短句也可回查", async () => {
  const tail = "棘爪与棘轮啮合。";
  const state = sourceState("本文记录试验背景。".repeat(1400) + "\n" + tail);
  const tool = organizer([output(), output(), output(), output({technicalSolutionQuotes: quote(tail)})]);
  const next = apply(state, await tool.organizeDisclosureMaterials({ state, instruction: "提取" }));
  assert.equal(tool.calls.length, 4);
  assert.equal(getUserTechnicalSolution(next), tail);
  assert.deepEqual(next.technicalSolutionQuotes, quote(tail));
});

test("首次漏摘时集中重试语义引文，仍只复制实际存在的文字", async () => {
  const state = sourceState(paragraph);
  const raw = solution.replace(/\n\n/g, "");
  const tool = organizer([
    output(),
    {
      technicalSolutionQuotes: quote(raw),
      chapterQuotes: { beneficialEffects: quote(effects) },
    },
  ]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
  );
  assert.equal(tool.calls.length, 2);
  assert.equal(getUserTechnicalSolution(next), raw);
  assert.equal(next.sections.beneficialEffects, effects);
});

test("首轮结构化输出失败时可用专门的语义引文复核恢复，不生成缺失章节", async () => {
  const state = sourceState(paragraph);
  const raw = solution.replace(/\n\n/g, "");
  const tool = organizer([
    new Error("structured output parse failed"),
    { technicalSolutionQuotes: quote(raw), chapterQuotes: {} },
  ]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "解析" }),
  );
  assert.equal(tool.calls.length, 2);
  assert.equal(getUserTechnicalSolution(next), raw);
  assert.equal(next.sections.techBackground, "");
  assert.equal(next.sections.beneficialEffects, "");
  assert.ok(!next.issues.some(issue => issue.message.includes("语义提取未完成")));
  assert.equal(next.sections.protectionPoints, "");
});

test("真实模型SDK能够序列化提取结构，章节字段全部必填并用空数组表达缺失", async () => {
  const { ChatOpenAI } = require("@langchain/openai");
  const requests = [];
  const failures = [];
  const raw = solution.replace(/\n\n/g, "");
  const response = output({
    technicalSolutionQuotes: quote(raw),
    chapterQuotes: {
      techBackground: quote(background),
      beneficialEffects: [],
      protectionPoints: [],
    },
  });
  const tool = organizer([], {
    ChatOpenAI: class extends ChatOpenAI {
      withStructuredOutput(...args) {
        const runnable = super.withStructuredOutput(...args);
        return {
          invoke: async (...input) => {
            try {
              return await runnable.invoke(...input);
            } catch (error) {
              failures.push(error.message);
              throw error;
            }
          },
        };
      }
      constructor(options) {
        super({
          ...options,
          modelName: "synthetic-model",
          apiKey: "synthetic-key",
          openAIApiKey: "synthetic-key",
          configuration: {
            apiKey: "synthetic-key",
            baseURL: "http://mock.invalid/v1",
            fetch: async (_url, init) => {
              const body = JSON.parse(init.body);
              requests.push(body);
              const indexed = indexedResponse(response, [
                ["system", ""],
                ["human", body.messages.at(-1).content],
              ]);
              const name = body.tools?.[0]?.function?.name;
              const message = name
                ? {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_extract",
                        type: "function",
                        function: { name, arguments: JSON.stringify(indexed) },
                      },
                    ],
                  }
                : { role: "assistant", content: JSON.stringify(indexed) };
              return new Response(
                JSON.stringify({
                  id: "synthetic-completion",
                  object: "chat.completion",
                  created: 0,
                  model: "synthetic-model",
                  choices: [
                    {
                      index: 0,
                      message,
                      finish_reason: name ? "tool_calls" : "stop",
                    },
                  ],
                  usage: {
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    total_tokens: 2,
                  },
                }),
                {
                  status: 200,
                  headers: { "content-type": "application/json" },
                },
              );
            },
          },
        });
      }
    },
  });
  const state = sourceState(paragraph);
  const next = apply(
    state,
    await tool
      .organizeDisclosureMaterials({
        state,
        instruction: "提取人工测试材料",
      })
      .catch((error) => {
        error.message += ` (${failures.join("; ")})`;
        throw error;
      }),
  );
  assert.equal(requests.length, 1);
  const schema =
    requests[0].response_format?.json_schema?.schema ||
    requests[0].tools[0].function.parameters;
  assert.ok(schema.required.includes("chapterRanges"));
  assert.deepEqual([...schema.properties.chapterRanges.required].sort(), [
    "beneficialEffects",
    "protectionPoints",
    "techBackground",
  ]);
  assert.equal(getUserTechnicalSolution(next), raw);
  assert.equal(next.sections.techBackground, background);
  assert.equal(next.sections.beneficialEffects, "");
});

test("模型改写参数、符号或来源时不能导入，无法提取的栏目保持空白", async () => {
  const state = sourceState(paragraph);
  const invalid = output({
    technicalSolutionQuotes: quote(
      solution.replace(/\n\n/g, "").replace("0.1C", "0.9C"),
    ),
    chapterQuotes: {
      beneficialEffects: quote("预热效率提高90%"),
      protectionPoints: [{ sourceId: "fabricated", quote: protection }],
    },
    basicInfo: {
      inventionName: "智能蓝牙电池",
      contactPerson: "李四",
      applicationType: "发明",
      technicalField: "航空技术",
    },
  });
  const tool = organizer([invalid, invalid]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "提取" }),
  );
  assert.equal(tool.calls.length, 2);
  assert.ok(Object.values(next.sections).every((text) => text === ""));
  assert.ok(next.issues.some((issue) => issue.section === "technicalSolution"));
});

test("只有目标没有实现方案时保持方案和其他缺失栏目为空，不自行生成", async () => {
  const state = sourceState(
    "希望设计一种更智能、更安全的系统，提高效率并降低成本。",
  );
  const tool = organizer([output(), output()]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "提取" }),
  );
  assert.equal(tool.calls.length, 2);
  assert.ok(Object.values(next.sections).every((text) => text === ""));
});

test("模型不可用时保留已识别的章节原文；无标题且无法提取时不伪造成功", async () => {
  const state = sourceState(tableText);
  const tool = organizer([new Error("offline")]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "提取" }),
  );
  assert.equal(getUserTechnicalSolution(next), solution);
  const failed = organizer([new Error("offline")]);
  const unstructured = sourceState(paragraph);
  await assert.rejects(
    failed.organizeDisclosureMaterials({
      state: unstructured,
      instruction: "提取",
    }),
    /未完成/,
  );
  assert.equal(unstructured.sections.technicalSolution, "");
});

test("空模板提示不当作章节原稿，参考文献中的方案不冒充用户方案", () => {
  const template = sourceState(
    "技术方案\n请描述各模块的连接关系、控制器的计算步骤及输出方式。\n有益效果\n请填写效果。",
  );
  assert.equal(
    extractDisclosureSections(template).technicalSolutionQuotes.length,
    0,
  );
  assert.equal(extractDisclosureSections(template).patches.length, 0);
  const external = sourceState("参考文献\n技术方案\n" + solution);
  assert.equal(
    extractDisclosureSections(external).technicalSolutionQuotes.length,
    0,
  );
});

test("语义补提也不能把参考专利、备注或模板说明作为自己的方案", async () => {
  for (const [text, suspect] of [
    ["参考专利\n技术方案\n棘爪与棘轮啮合。", "棘爪与棘轮啮合。"],
    ["技术方案\n[备注]本例采用齿轮传动。", "[备注]本例采用齿轮传动。"],
    ["核心技术方案\n请描述具体连接关系。", "请描述具体连接关系。"],
  ]) {
    const state = sourceState(text);
    const unsafe = output({ technicalSolutionQuotes: quote(suspect) });
    const tool = organizer([unsafe, unsafe]);
    const next = apply(state, await tool.organizeDisclosureMaterials({ state, instruction: "提取" }));
    assert.equal(next.sections.technicalSolution, "");
    assert.equal(getUserTechnicalSolution(next), "");
  }
});

test("用户已填写内容不被上传覆盖，手动清空后只使用新上传原文", () => {
  const state = sourceState(tableText);
  const imported = apply(state, extractDisclosureSections(state));
  const manual = saveDisclosureWritingStep(imported, {
    action: "save-step",
    operationId: "manual",
    baseVersion: 0,
    sections: {
      technicalSolution: "传感器采集温度，控制器输出信号并调节水泵转速。",
    },
  });
  assert.equal(
    getUserTechnicalSolution(apply(manual, extractDisclosureSections(manual))),
    manual.sections.technicalSolution,
  );
  const cleared = saveDisclosureWritingStep(imported, {
    action: "save-step",
    operationId: "clear",
    baseVersion: 0,
    sections: { technicalSolution: "" },
  });
  assert.equal(
    getUserTechnicalSolution(
      apply(cleared, extractDisclosureSections(cleared)),
    ),
    "",
  );
  cleared.sources.push({
    id: "new-upload",
    label: "新材料.docx",
    text: "技术方案\n" + solution,
  });
  assert.equal(
    getUserTechnicalSolution(
      apply(cleared, extractDisclosureSections(cleared)),
    ),
    solution,
  );
});

test("引文只允许空白差异，不能容忍参数变化、乱序、未知来源或技术符号变化", () => {
  const state = sourceState(solution);
  assert.equal(
    alignMaterialQuotes(state, quote(solution.replace(/\s/g, "")))[0].quote,
    solution,
  );
  assert.deepEqual(
    alignMaterialQuotes(state, quote(solution.replace("≤", "<"))),
    [],
  );
  assert.deepEqual(
    alignMaterialQuotes(state, [{ sourceId: "unknown", quote: solution }]),
    [],
  );
  assert.deepEqual(
    alignMaterialQuotes(state, [...quote("S3："), ...quote("S1：")]),
    [],
  );
});

function tableDocument(rows) {
  const xmlEscape = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const zip = new AdmZip();
  zip.addFile(
    "[Content_Types].xml",
    Buffer.from(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
  );
  zip.addFile(
    "_rels/.rels",
    Buffer.from(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
  );
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>' +
        rows
          .map(
            (row) =>
              "<w:tr>" +
              row
                .map(
                  (cell) =>
                    "<w:tc>" +
                    cell
                      .split("\n\n")
                      .map(
                        (line) =>
                          '<w:p><w:r><w:t xml:space="preserve">' +
                          xmlEscape(line) +
                          "</w:t></w:r></w:p>",
                      )
                      .join("") +
                    "</w:tc>",
                )
                .join("") +
              "</w:tr>",
          )
          .join("") +
        "</w:tbl></w:body></w:document>",
    ),
  );
  return zip.toBuffer();
}

test("真实 DOCX 模板表格保留各章节原文，步骤和数值与文档相同", async () => {
  const { extractDisclosureWritingMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");
  const buffer = tableDocument([
    ["1.2 技术背景", background],
    ["1.3本发明的技术方案", solution],
    ["1.4有益效果", effects],
    ["1.5技术关键点和欲保护点", protection],
  ]);
  const text = (await mammoth.extractRawText({ buffer })).value;
  const actual = await extractDisclosureWritingMaterial({ fileName: "模板.docx", buffer });
  assert.equal(actual.tables.length, 0);
  assert.equal(actual.text.trim(), text.trim());
  const state = sourceState(actual.text);
  const tool = organizer([new Error("offline")]);
  const next = apply(
    state,
    await tool.organizeDisclosureMaterials({ state, instruction: "导入DOCX" }),
  );
  assert.equal(getUserTechnicalSolution(next), solution);
  assert.equal(next.sections.beneficialEffects, effects);
});

test("DOCX 数据表以真实单元格供 AI 分类，按编号生成章节且不把表格转写成正文", async () => {
  const { extractDisclosureWritingMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");
  const { sectionWithTables, tablesForSection } = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
  const buffer = tableDocument([
    ["指标", "现有技术", "本发明"],
    ["预热时间", "20 min", "12 min"],
  ]);
  const material = await extractDisclosureWritingMaterial({ fileName: "参数.docx", buffer });
  const state = sourceState(material.text);
  state.sources[0].tables = material.tables;
  const tool = organizer([output({ chapterQuotes: { beneficialEffects: quote(material.text) } })]);
  const next = apply(state, await tool.organizeDisclosureMaterials({ state, instruction: "解析附件" }));
  const sent = JSON.parse(tool.calls[0][1][1]);
  assert.equal(sent.fragments.map(item => item.text).join(""), material.text);
  assert.equal(sent.tables.length, 1);
  assert.equal(sent.tables[0].fragmentId, sent.fragments[0].id);
  assert.equal(sent.tables[0].tableId, material.tables[0].id);
  assert.match(sent.tables[0].text, /C2=现有技术\tC3=本发明\nR2\t预热时间\t20 min\t12 min/);
  assert.equal(sent.tables[0].truncated, false);
  assert.equal(tablesForSection(next, "beneficialEffects").length, 1);
  assert.doesNotMatch(next.sections.beneficialEffects, /附表-|12 min/);
  assert.match(sectionWithTables(next, "beneficialEffects"), /预热时间\t20 min\t12 min/);
});

test("超长单行明确报出行号和限制，不把残缺单元格当作完整数据，保留原始材料", async () => {
  const { extractDisclosureWritingMaterial } = require("../../src/modules/disclosure/server/material-parser.ts");
  const value = "循环温度记录".repeat(3000) + "末行记录";
  const buffer = tableDocument([["指标", "测试值"], ["温度变化", value]]);
  const material = await extractDisclosureWritingMaterial({ fileName: "试验数据.docx", buffer });
  const state = sourceState("普通文字".repeat(2300) + "。\n" + material.text);
  state.sources[0].tables = material.tables;
  const tool = organizer([output(), output()]);
  await assert.rejects(tool.organizeDisclosureMaterials({ state, instruction: "解析附件" }), /表1第2行超出单批容量/);
  const sent = tool.calls.map(messages => JSON.parse(messages[1][1]));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].tables, undefined);
  const preview = sent[1].tables[0];
  assert.equal(preview.truncated, true);
  assert.equal(preview.text, "");
  assert.match(preview.warning, /第2行超出单批容量/);
  assert.doesNotMatch(preview.text, /末行记录/);
  assert.ok(preview.text.length + sent[1].fragments.map(item => item.text).join("").length <= 12000);
  assert.equal(state.sources[0].tables[0].rows[1].cells[1].paragraphs[0].runs[0].text, value);
});

test("长表按原行完整传入分类服务，每批重复列标题，最后一行与原文定位不丢失",async()=>{
  const { pastedTable }=require("../../src/modules/disclosure/domain/pasted-tables.ts");
  const { tableMarker }=require("../../src/modules/disclosure/domain/disclosure-tables.ts");
  const id=crypto.randomUUID();
  const table=pastedTable(id,[["组别","条件记录"],...Array.from({length:150},(_,i)=>["试验"+i,"测试条件".repeat(30)+i])].map(row=>row.map(text=>({text,rowSpan:1,columnSpan:1}))));
  const state=sourceState("温控试验的条件如下。\n"+tableMarker(id));
  state.sources[0].tables=[table];
  const tool=organizer(Array.from({length:10},()=>output()));
  await tool.organizeDisclosureMaterials({state,instruction:"解析附件"});
  const payloads=tool.calls.map(messages=>JSON.parse(messages[1][1]));
  const batches=payloads.flatMap(payload=>payload.tables ?? []);
  assert.equal(payloads.filter(payload=>!payload.tables).length,1,"漏提复核只再发送一次正文");
  assert.ok(batches.length>1);
  assert.ok(batches.every((batch,i)=>batch.batch===i+1 && batch.total===batches.length && batch.tableId===id && batch.text.includes("C2=条件记录")));
  assert.equal(batches.map(batch=>batch.text).join("\n").match(/^R\d+\t/gm).length,150);
  assert.match(batches.at(-1).text,/试验149/);
});
