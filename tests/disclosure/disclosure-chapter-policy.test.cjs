require("../helpers/register.cjs");
// 此文件的桩只模拟原生 Schema；自动 JSON 协议由真实 SDK 矩阵单独覆盖。
process.env.AI_VISION_STRUCTURED_OUTPUT_MODE = "json_schema";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const { initialState } = require("../../src/modules/disclosure/contracts.ts");
const {
  applyExtractedUserChapters,
  getUserChapter,
} = require("../../src/modules/disclosure/domain/chapter-policy.ts");
const { applyModelResult } = require("../../src/modules/disclosure/domain/quality.ts");
const {
  saveDisclosureWritingStep,
} = require("../../src/modules/disclosure/domain/writing-flow.ts");
const original =
  "温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。";
const command = (action, extra = {}) => ({
  action,
  message: "优化已有原稿",
  operationId: crypto.randomUUID(),
  baseVersion: 0,
  ...extra,
});
const result = (patches) => ({
  ...(patches.some(patch => ["beneficialEffects", "protectionPoints"].includes(patch.section)) &&
    { chapterReview: { completeness: { level: "complete", reason: "已说明温度控制方式。", missingItems: [] } } }),
  facts: [],
  questions: [],
  issues: [],
  reply: "已处理",
  patches,
});
function loadOptimizer(path = "../../src/modules/disclosure/server/services/section-optimization/service.ts") {
  const filename =
    require.resolve(path);
  delete require.cache[filename];
  const queue = [];
  const requests = [];
  let calls = 0;
  const originalLoad = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@/infrastructure/ai/task-model") return require("../helpers/task-model-mock.cjs")(Module._load("@langchain/openai"));
    if (name === "@langchain/openai")
      return {
        ChatOpenAI: class {
          async invoke(messages, options) {
            calls++;
            const protocol = messages[0][1];
            requests.push({ messages: messages.slice(1), options, protocol,
              schema: undefined });
            if (!queue.length) throw new Error("unexpected model call");
            const response = queue.shift();
            if (response instanceof Error) throw response;
            return { content: JSON.stringify(response) };
          }
          withStructuredOutput(schema) {
            return {
              invoke: async (messages) => {
                calls++;
                requests.push({ schema, messages });
                if (!queue.length) throw new Error("unexpected model call");
                const response = queue.shift();
                if (response instanceof Error) throw response;
                return response;
              },
            };
          }
        },
      };
    if (name === "@langfuse/langchain") return { CallbackHandler: class {} };
    if (name === "@/modules/disclosure/contracts")
      return require("../../src/modules/disclosure/contracts.ts");
    if (name === "@/modules/disclosure/domain/technical-solution-policy")
      return require("../../src/modules/disclosure/domain/technical-solution-policy.ts");
    return originalLoad.call(this, name, ...args);
  };
  try {
    return { ...require(filename), queue, requests, calls: () => calls };
  } finally {
    Module._load = originalLoad;
  }
}
const input = {
  section: "beneficialEffects",
  userDraft: "改善温度控制。",
  technicalSolution: original,
};

test("有益效果和保护点的生成、复核使用普通聊天协议并保留JSON契约", async () => {
  for (const section of ["beneficialEffects", "protectionPoints"]) {
    const tool = loadOptimizer();
    tool.queue.push(
      { approved: true, issues: [], paragraphs: [{ text: input.userDraft }], optimizationBasis: null },
      { blockingIssues: [], onlyCosmetic: null, confirmedImprovement: null, quantityChecks: null },
    );
    await tool.optimizeDisclosureSection({ ...input, section });
    assert.equal(tool.requests.length, 2);
    for (const { protocol, options } of tool.requests) {
      assert.equal(options.response_format, undefined);
      assert.match(protocol, /仅允许以下一种纯文本格式/);
      assert.doesNotMatch(protocol, /任选一种|也可返回/);
    }
  }
});

test("章节撰写保留专业短句并检查占位符，不再用词表否决已评估方案", async () => {
  const tool = loadOptimizer();
  tool.queue.push({approved:true,issues:[],paragraphs:[{text:"按电池温度调节泵速，可改善温度控制。"}]},{blockingIssues:[],onlyCosmetic:true});
  assert.equal(await tool.optimizeDisclosureSection({...input,userDraft:""}), "按电池温度调节泵速，可改善温度控制。");
  await assert.rejects(
    tool.optimizeDisclosureSection({ ...input, technicalSolution: "待补充" }),
    /请填写技术方案正文/,
  );
  assert.equal(tool.calls(), 2);
  const text = "棘爪与棘轮啮合有助于防止卷筒反转。";
  tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
  assert.equal(await tool.optimizeDisclosureSection({
    ...input, userDraft: "", technicalSolution: "棘爪与棘轮啮合，限制卷筒反转。",
  }), text);
  assert.equal(tool.calls(), 4);
});
test("只有核心方案时三个栏目都可生成初稿，候选稿经复核后进入建议", async () => {
  for (const section of ["techBackground", "beneficialEffects", "protectionPoints"]) {
    const tool = loadOptimizer();
    const text = "通过电池温度采集与水泵转速调节配合，可改善温度控制。";
    tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
    assert.equal(await tool.optimizeDisclosureSection({...input,section,userDraft:""}), text);
    const state = initialState();
    state.sections.technicalSolution = original;
    state.sources.push({id:"user", label:"用户编辑：technicalSolution",text:original});
    const next = applyModelResult(state, result([{section,content:text,reason:"参考初稿"}]), command("revise",{section}));
    assert.equal(next.sections[section], "");
    assert.equal(next.suggestions.find(item=>item.section===section).content,text);
  }
});

test("背景可由标题领域和待解决问题生成，无需先填写核心方案", async () => {
  const tool = loadOptimizer();
  const text = "现有水泵固定转速运行，温度变化时可能出现冷却能力与需求不匹配。";
  tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
  assert.equal(await tool.optimizeDisclosureSection({...input,section:"techBackground",technicalSolution:"",userDraft:"水泵转速固定，温度调节不及时。",context:JSON.stringify({inventionName:"电池温控",technicalField:"热管理"})}),text);
});

test("背景为空且尚无方案时，根据标题领域生成候选稿并允许用户选择", async () => {
  const tool = loadOptimizer();
  const text = "电池温度随运行条件变化，温度调节存在响应及时性的需求。";
  tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
  const content = await tool.optimizeDisclosureSection({...input,section:"techBackground",technicalSolution:"",userDraft:"",context:JSON.stringify({inventionName:"电池温控",technicalField:"热管理"})});
  assert.equal(content,text);
  const state = initialState();
  state.sections.inventionName="电池温控";
  state.sections.technicalField="热管理";
  const next = applyModelResult(state,result([{section:"techBackground",content,reason:"参考初稿"}]),command("revise",{section:"techBackground"}));
  assert.equal(next.suggestions[0].content,text);
  assert.equal(next.sections.techBackground,"");
  assert.equal(next.messages.at(-1).text,"已处理");
});
test('手动背景先于方案优化时，生成及复核均明确跳过方案相关性比较',async()=>{
 const tool=loadOptimizer();
 const draft='现有水泵以固定转速运行，电池温度变化时难以调节冷却流量。';
 const content='现有水泵以固定转速运行，冷却流量不能随电池温度变化调节，因而可能难以匹配不同运行条件下的冷却需求。';
 tool.queue.push({approved:true,issues:[],paragraphs:[{text:content}]},{blockingIssues:[]});
 const actual=await tool.optimizeDisclosureSection({...input,section:'techBackground',technicalSolution:'',userDraft:draft,context:JSON.stringify({inventionName:'电池温控装置',technicalField:'电池热管理'})});
 assert.equal(actual,content);
 for(const request of tool.requests)assert.match(request.messages[0][1],/不得执行背景与技术方案的相关性比较/);
 assert.doesNotMatch(tool.requests[0].messages[0][1],/例如：核心方案为电池温度/);
});
test('无方案时模型连续拒绝不能显示与不存在的方案不相关',async()=>{
 const tool=loadOptimizer();
 tool.queue.push(...Array.from({length:2},()=>({approved:false,issues:['缺少方案无法判断相关性'],paragraphs:[]})));
 await assert.rejects(tool.optimizeDisclosureSection({...input,section:'techBackground',technicalSolution:'',context:'电池温控领域'}),error=>!error.message.includes('与核心技术方案不相关')&&error.message.includes('不执行方案相关性判断'));
 assert.equal(tool.calls(),2);
});

test("文档逻辑核查覆盖全部章节，丢弃无法定位原文的意见", async () => {
  const tool = loadOptimizer("../../src/modules/disclosure/server/services/document-logic/service.ts");
  const state = initialState();
  state.sections.technicalSolution = original;
  state.sections.protectionPoints = "汽车外壳的连接结构。";
  tool.queue.push({issues:[
    {section:"protectionPoints",quote:"汽车外壳的连接结构",relatedSection:"technicalSolution",relatedQuote:"温度传感器采集电池温度",reason:"保护点涉及外壳，与温控方案脱节，请核实。"},
    {section:"beneficialEffects",quote:"未提供的效果",relatedSection:"technicalSolution",relatedQuote:"并不存在的原文",reason:"虚构问题"},
  ]});
  const issues = await tool.checkDocumentLogic(state.sections);
  assert.equal(issues.length,1);
  assert.equal(issues[0].section,"protectionPoints");
  assert.match(issues[0].message,/章节逻辑核查/);
  assert.deepEqual(JSON.parse(tool.requests[0].messages[1][1]),state.sections);
  assert.equal(state.sections.protectionPoints,"汽车外壳的连接结构。");
});

test("允许由既有控制关系推导的定性效果，完整核查后才返回建议", async () => {
  const tool = loadOptimizer();
  const text = "根据电池温度调节水泵转速，有助于改善温度控制的及时性。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text }] },
    { blockingIssues: [] },
  );
  assert.equal(await tool.optimizeDisclosureSection(input), text);
  assert.equal(tool.calls(), 2);
});
test("优化依据作为独立字段返回，展示前核对原文和修改片段", async () => {
  const tool = loadOptimizer();
  const userDraft = "有效改善温度控制的及时性。";
  const text = "根据电池温度调节水泵转速，可改善温度控制的及时性。";
  const valid = {
    source: "technicalSolution",
    quote: "控制器比较温差并输出控制信号，调节水泵转速",
    revisedQuote: "根据电池温度调节水泵转速",
    reason: "补充泵速调节的依据，交代该技术手段如何改善温控。",
  };
  tool.queue.push({
    approved: true, issues: [], paragraphs: [{ text }],
    optimizationBasis: [valid, valid, { ...valid, quote: "通过旁通阀调节流量" },
      { ...valid, revisedQuote: "根据电池温度调节水泵转速，可改善温度控制的及时性。" },
      { source: "draft", quote: userDraft, revisedQuote: "可改善温度控制的及时性。",
        reason: "调整效果措辞。" }],
  }, { blockingIssues: [] });
  const result = await tool.buildDisclosureSectionSuggestion({ ...input, userDraft });
  assert.deepEqual(result, { content: text, optimizationBasis: [valid] });
});
test("复核认定整章只是同义改写时，返回原稿并清除优化依据", async () => {
  const tool = loadOptimizer();
  const userDraft = "冷却液在流经电池模组时带走其所产生的热量，从而使温度得到控制。";
  const text = "电池模组产生的热量由流过模组的冷却液带走，从而控制模组温度。";
  tool.queue.push({
    approved: true, issues: [], paragraphs: [{ text }],
    optimizationBasis: [{ source: "draft", quote: userDraft, revisedQuote: text, reason: "替换说法。" }],
  }, { blockingIssues: [], onlyCosmetic: true });
  assert.deepEqual(await tool.buildDisclosureSectionSuggestion({ ...input, userDraft }), {
    content: userDraft,
    optimizationBasis: [],
  });
});
test("只添加连接词，即使复核声称修复逻辑也不生成优化建议", async () => {
  const tool = loadOptimizer();
  const userDraft = "控制器识别电池温差。循环泵增加流量，有助于均衡各模组温度。";
  const suggestion = "控制器识别电池温差。因此，循环泵增加流量，进而有助于均衡各模组温度。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text: suggestion }] },
    { blockingIssues: [], confirmedImprovement: { type: "logic", sourceQuote: userDraft, suggestionQuote: suggestion } },
  );
  assert.deepEqual(await tool.buildDisclosureSectionSuggestion({ ...input, userDraft }), {
    content: userDraft, optimizationBasis: [],
  });
});
test("简短的口语修订通过复核，材料欠缺则返回具体待补事项", async () => {
  const tool = loadOptimizer();
  const userDraft = "水泵罢工时切断电源，以保护电机。";
  const text = "水泵故障时切断电源，以保护电机。";
  const reason = "请补充判定水泵故障的依据，以说明切断电源的触发条件。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text }] },
    {
      confirmedImprovement: { type: "register", sourceQuote: userDraft, suggestionQuote: text },
      blockingIssues: [{ type: "missingInformation", sourceQuote: userDraft, suggestionQuote: text, reason }],
    },
  );
  assert.deepEqual(await tool.buildDisclosureSectionSuggestion({ ...input, userDraft }), {
    content: text,
    optimizationBasis: [],
    reviewedImprovement: true,
    optimizationReviewNotes: [{ quote: text, reason }],
  });
  assert.equal(tool.calls(), 2);
});
test("有益效果缺少有据可补的中间环节时定向重试", async () => {
  const tool = loadOptimizer();
  const userDraft = "调节水泵转速有助于减小模组温差。";
  const technicalSolution = "温差增大时，控制器提高水泵转速以增加循环流量，带走更多热量。";
  const text = "温差增大时，提高水泵转速可增加循环流量，带走更多热量，有助于减小模组温差。";
  const issue = {
    type: "completenessGap", sourceQuote: userDraft, suggestionQuote: userDraft,
    reason: "补充提高泵速、增加循环流量与减小模组温差的联系。",
  };
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text: userDraft }] },
    { blockingIssues: [issue], onlyCosmetic: true },
    { approved: true, issues: [], paragraphs: [{ text }] },
    { blockingIssues: [], confirmedImprovement: { type: "completeness", sourceQuote: userDraft, suggestionQuote: text } },
  );
  const result = await tool.buildDisclosureSectionSuggestion({ ...input, userDraft, technicalSolution });
  assert.equal(result.content, text);
  assert.equal(result.reviewedImprovement, true);
  assert.deepEqual(JSON.parse(tool.requests[2].messages[1][1]).reviewCorrections, [issue]);
});
test("有益效果可说明核心方案中的部件作用，部件编号不阻塞定性优化", async () => {
  const tool = loadOptimizer();
  const technicalSolution = "2. 根据权利要求1所述，外壳（305）连接底板（1）和动模（4），所述动模（4）开设出风孔（5），所述出风孔（5）连通气路系统。";
  const text = "气路系统通过动模（4）的出风孔（5）向型腔送气，可辅助透镜脱模。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text }] },
    { blockingIssues: [], quantityChecks: [] },
  );
  assert.equal(await tool.optimizeDisclosureSection({
    section: "beneficialEffects", userDraft: "送气可辅助透镜脱模。", technicalSolution,
  }), text);
  const evidence = JSON.parse(tool.requests[1].messages[1][1]);
  assert.deepEqual(evidence.candidateQuantities, []);
  assert.deepEqual(evidence.sourceQuantities, []);
  assert.equal(evidence.technicalSolution, technicalSolution);
});
test("有益效果优化不得删除表格的示例数据限定", async () => {
  const tool = loadOptimizer();
  const values = "就界面阻抗而言，现有技术为180 Ω·cm²，本发明为45 Ω·cm²。";
  tool.queue.push({ approved: true, issues: [], paragraphs: [{ text: values }] });
  await assert.rejects(tool.optimizeDisclosureSection({
    ...input, userDraft: `原文注明“示例数据，需替换为实测”。\n${values}`,
  }), /遗漏表格的数据限定/);
  assert.equal(tool.calls(), 1);
});
test("生成及优化遵循精简总分要求，已有完整总分稿保持编号", async () => {
  const tool = loadOptimizer();
  const summary = "本发明通过温度采集和泵速调节改善温控。";
  const text = `${summary}\n1、传感器采集电池温度，为调节提供依据。\n2、控制器按温差调节泵速，使冷却能力适应需求。`;
  tool.queue.push({approved:true,issues:[],paragraphs:text.split("\n").map(text=>({text}))},{blockingIssues:[]});
  assert.equal(await tool.optimizeDisclosureSection({...input,userDraft:""}),text);
  assert.match(tool.requests[0].messages[0][1],/精简总分结构/);
  assert.match(tool.requests[0].messages[0][1],/不凑点数/);
  assert.match(tool.requests[0].messages[0][1],/保留技术条件、独有事实及数值限定/);
});

test("优化段落用单个换行分隔，不产生空白段落", async () => {
  const tool = loadOptimizer();
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text: "第一段。\n\n第二段。" }, { text: "第三段。" }] },
    { blockingIssues: [] },
  );
  assert.equal(await tool.optimizeDisclosureSection(input), "第一段。\n1、第二段。\n2、第三段。");
});
test("原稿与核心方案不相关时保守重试仍无法通过则保留原稿", async () => {
  for (const section of ["beneficialEffects", "protectionPoints"]) {
    const tool = loadOptimizer();
    tool.queue.push({
      approved: false,
      issues: ["汽车外壳结构未涉及电池温控方案"],
      paragraphs: [],
    }, { approved: false, issues: ["汽车外壳结构未涉及电池温控方案"], paragraphs: [] });
    const unrelated = {
      ...input,
      section,
      userDraft: "汽车外壳的加强筋结构。",
    };
    await assert.rejects(
      tool.optimizeDisclosureSection(unrelated),
      /与核心技术方案不相关：汽车外壳结构未涉及电池温控方案.*已保留用户原稿/,
    );
    assert.equal(tool.calls(), 2);
    assert.equal(unrelated.userDraft, "汽车外壳的加强筋结构。");
    const request = JSON.parse(tool.requests[0].messages[1][1]);
    assert.equal(request.userDraft, unrelated.userDraft);
    assert.equal(request.technicalSolution, original);
  }
});
test("相关同义表达和简短原稿可优化，不需要任何逐字引文", async () => {
  for (const userDraft of [
    "依据电池热状态调整循环泵运行，有助于散热。",
    "好用",
  ]) {
    const tool = loadOptimizer();
    const text = "依据电池热状态调整循环泵运行，有助于改善温控响应。";
    assert.equal(original.includes(text), false);
    tool.queue.push(
      { approved: true, issues: [], paragraphs: [{ text }] },
      { blockingIssues: [] },
    );
    assert.equal(
      await tool.optimizeDisclosureSection({ ...input, userDraft }),
      text,
    );
    assert.deepEqual(
      tool.requests[0].protocol.includes("不附加解释、JSON字段或优化依据"),
      true,
    );
    assert.match(
      tool.requests[0].messages[0][1],
      /简短、笼统或表达不同不等于不相关/,
    );
  }
});
test("方案明确包含外壳参与散热时可归纳相应保护点", async () => {
  const tool = loadOptimizer();
  const text = "电池散热板与汽车外壳之间的导热连接关系。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text }] },
    { blockingIssues: [] },
  );
  assert.equal(
    await tool.optimizeDisclosureSection({
      ...input,
      section: "protectionPoints",
      userDraft: text,
      technicalSolution:
        original + "电池散热板通过导热垫连接汽车外壳，将热量传递至外壳。",
    }),
    text,
  );
});
test("相关性通过后仍拦截新增无依据数值", async () => {
  const tool = loadOptimizer();
  tool.queue.push({
    approved: true,
    issues: [],
    paragraphs: [{ text: "实测效率提高30%。" }],
  }, { blockingIssues:[],quantityChecks:[{candidateId:"C1",sourceId:null,status:"unsupported",sameObject:false,sameConditions:false,sameMeaning:false,reason:"没有效率提高30%的来源"}] });
  await assert.rejects(tool.optimizeDisclosureSection(input), /数值事实未通过核验.*30%/);
  assert.equal(tool.calls(), 2);
});
test("原文及优化结果中的专利段落号不参与参数校验", async () => {
 const tool=loadOptimizer();
 const text="[0003]根据电池温度调节水泵转速，有助于改善温控。";
 tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
 assert.equal(await tool.optimizeDisclosureSection({...input,userDraft:"[0002]改善温度控制。"}),text);
});
test("章节服务接受同一条件下的等价单位换算，且复核必须逐项提供来源", async () => {
 const tool=loadOptimizer(); const text="控制器在车辆静止时的响应延迟为1s。";
 tool.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[],quantityChecks:[{candidateId:"C1",sourceId:"D1",status:"supported",sameObject:true,sameConditions:true,sameMeaning:true,reason:"相同车辆静止条件下，1000ms等于1s"}]});
 assert.equal(await tool.optimizeDisclosureSection({...input,userDraft:"控制器在车辆静止时的响应延迟为1000ms。"}),text);
 const payload=JSON.parse(tool.requests[1].messages[1][1]);
 assert.equal(payload.sourceQuantities[0].quote,"1000ms"); assert.equal(payload.candidateQuantities[0].quote,"1s");
 const missing=loadOptimizer();
 missing.queue.push({approved:true,issues:[],paragraphs:[{text}]},{blockingIssues:[]});
 await assert.rejects(missing.optimizeDisclosureSection({...input,userDraft:text}),/未完成对象、单位及条件/);
});
test("相同数字移到不同对象或删除工况时，复核结论会阻止输出正文", async () => {
 for(const flag of ["sameObject","sameConditions"]) {
  const tool=loadOptimizer();
  tool.queue.push({approved:true,issues:[],paragraphs:[{text:"控制器温度为10℃。"}]},{blockingIssues:[],quantityChecks:[{candidateId:"C1",sourceId:"D1",status:"supported",sameObject:true,sameConditions:true,sameMeaning:true,[flag]:false,reason:"数值对应对象或使用条件发生变化"}]});
  await assert.rejects(tool.optimizeDisclosureSection({...input,userDraft:"低温启动时电池温度为10℃。"}),/对象或使用条件发生变化/);
 }
});
test("保护点的分点编号不误判为实验参数，新增数字必须与原稿中的数值完整匹配", async () => {
  let tool = loadOptimizer();
  const text = "1. 温度传感器采集电池温度。\n2. 控制器调节水泵转速。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text }] },
    { blockingIssues: [] },
  );
  assert.equal(
    await tool.optimizeDisclosureSection({
      ...input,
      section: "protectionPoints",
    }),
    "本发明的技术关键点和欲保护点如下。\n1、温度传感器采集电池温度。\n2、控制器调节水泵转速。",
  );
  tool = loadOptimizer();
  tool.queue.push({
    approved: true,
    issues: [],
    paragraphs: [{ text: "降低1摄氏度。" }],
  }, {blockingIssues:[],quantityChecks:[{candidateId:"C1",sourceId:"D1",status:"supported",sameObject:true,sameConditions:true,sameMeaning:true,reason:"模拟模型错误放行，程序仍应拦截"}]});
  await assert.rejects(
    tool.optimizeDisclosureSection({ ...input, userDraft: "降低10摄氏度。" }),
    /不等价/,
  );
});
test("建议引入新部件被拦截后，定向重试允许语义一致的改写", async () => {
  const tool = loadOptimizer();
  tool.queue.push(
    {
      approved: true,
      issues: [],
      paragraphs: [{ text: "增加蓝牙模块实现远程控制。" }],
    },
    { blockingIssues: [{
      type: "unsupportedAddition", sourceQuote: null,
      suggestionQuote: "增加蓝牙模块实现远程控制",
      reason: "核心方案没有蓝牙或远程控制",
    }] },
    { approved: true, issues: [], paragraphs: [{ text: "改善温度调节效果。" }] },
    { blockingIssues: [] },
  );
  assert.equal(await tool.optimizeDisclosureSection(input), "改善温度调节效果。");
  assert.equal(tool.calls(), 4);
  assert.match(tool.requests[2].messages[0][1], /定向重试/);
  assert.deepEqual(JSON.parse(tool.requests[2].messages[1][1]).previousReviewIssues, ["核心方案没有蓝牙或远程控制"]);
});
test("复核结论与同义改写说明冲突时，重新核查同一份建议", async () => {
  const { OutputParserException } = require("@langchain/core/output_parsers");
  const userDraft = "脱硫塔浆液循环泵高功率水平的运行方式也不可避免的造成了大量的能源和经济浪费。";
  const text = userDraft.replace("不可避免的造成", "不可避免地造成");
  const reason = "原稿被改写为“不可避免地造成”，属同义改写，可接受；未发现新增技术内容。";
  for (const review of [
    { approved: false, issues: [reason] },
    new OutputParserException("复核响应未通过结构校验"),
    { blockingIssues: [{
      type: "changedFact", sourceQuote: "不可避免的造成",
      suggestionQuote: "不可避免地造成", reason,
    }] },
  ]) {
    const tool = loadOptimizer();
    tool.queue.push(
      { approved: true, issues: [], paragraphs: [{ text }] },
      review,
      { blockingIssues: [], quantityChecks: [] },
    );
    assert.equal(await tool.optimizeDisclosureSection({
      section: "techBackground", userDraft,
      technicalSolution: "控制器接收脱硫塔传感器采集的浆液信号，并依据负荷变化调节循环泵转速。",
    }), text);
    assert.equal(tool.calls(), 3);
    assert.equal(tool.requests[1].messages[1][1], tool.requests[2].messages[1][1]);
    assert.match(tool.requests[2].messages[0][1], /重新独立核查同一份建议/);
  }
});
test("复核持续缺少有效引文时保留原稿并报告复核未完成", async () => {
  const tool = loadOptimizer();
  const text = "改善温控效果。";
  const review = { blockingIssues: [{
    type: "changedFact", sourceQuote: "原稿中没有的引文",
    suggestionQuote: text, reason: "原稿的效果发生变化",
  }] };
  tool.queue.push({ approved: true, issues: [], paragraphs: [{ text }] }, review, review);
  await assert.rejects(tool.optimizeDisclosureSection(input), /技术事实复核未返回可核验的结论.*已保留用户原稿/);
  assert.equal(tool.calls(), 3);
});
test("技术背景按现有做法补足定性后果，复核发现只润色时定向重试", async () => {
  for (const fixture of [
    {
      draft: "更换工件规格时，先松开定位板的固定螺栓，手工移动后再重新紧固。",
      solution: "定位板与导轨连接，通过快锁部件固定定位板在导轨上的位置。",
      gap: "可说明频繁换型时重复松开和紧固会增加换型操作步骤。",
      addition: "当工件规格频繁切换时，每次都要重新松开、移动和紧固定位板，增加了换型操作步骤。",
    },
    {
      draft: "任务处理器按请求到达顺序逐条执行，紧急任务和普通任务进入同一个队列。",
      solution: "处理器接收请求后按优先级分队列，先处理紧急队列的数据，再执行普通任务。",
      gap: "可说明普通任务积压时，后到的紧急请求需要等待前序任务。",
      addition: "当普通任务积压时，后到的紧急请求须等待排在前面的任务完成，响应延迟可能增加。",
      quantityChecks: [{
        candidateId: "C1", sourceId: "D1", status: "supported",
        sameObject: true, sameConditions: true, sameMeaning: true, reason: "两类任务仍进入同一个队列",
      }],
    },
  ]) {
    const tool = loadOptimizer();
    const backgroundFindings = `原稿只写出现有做法，${fixture.gap}`;
    tool.queue.push(
      { approved: true, issues: [], paragraphs: [{ text: fixture.draft }] },
      { quantityChecks: fixture.quantityChecks, blockingIssues: [{
        type: "backgroundGap", sourceQuote: fixture.draft,
        suggestionQuote: fixture.draft, reason: fixture.gap,
      }] },
      { approved: true, issues: [], paragraphs: [{ text: fixture.draft }, { text: fixture.addition }] },
      { blockingIssues: [], quantityChecks: fixture.quantityChecks },
    );
    const suggestion = await tool.optimizeDisclosureSection({
      section: "techBackground",
      userDraft: fixture.draft,
      technicalSolution: fixture.solution,
      backgroundFindings,
    });
    assert.equal(suggestion, fixture.draft + "\n" + fixture.addition);
    assert.equal(tool.calls(), 4);
    assert.match(tool.requests[0].messages[0][1], /主动结合已有部件、变量、操作或数据关系/);
    assert.match(tool.requests[1].messages[0][1], /允许从原稿的现有做法.*得出有依据的定性解释/);
    assert.equal(JSON.parse(tool.requests[0].messages[1][1]).backgroundFindings, backgroundFindings);
    const retry = JSON.parse(tool.requests[2].messages[1][1]);
    assert.deepEqual(retry.previousReviewIssues, [fixture.gap]);
    assert.equal(retry.previousSuggestion, fixture.draft);
    assert.equal(retry.reviewCorrections[0].suggestionQuote, fixture.draft);
  }
});
test("背景仍有解释可完善时返回通过事实核验的建议和独立复核提示", async () => {
  const tool = loadOptimizer();
  const userDraft = "透镜成型后通过顶针脱模，顶针直接作用于透镜光学面时可能留下印痕。";
  const technicalSolution = "在动模外表面开设出风孔，将出风孔与气路管道连接。气路向型腔通气以破除透镜与动模之间的真空吸附，再通过顶针顶出透镜。";
  const text = "透镜成型后可用顶针顶出。透镜与动模间若存在真空吸附，顶出阻力可能增大。顶针直接作用于透镜光学面时可能留下印痕。";
  const candidate = { approved: true, issues: [], paragraphs: [{ text }] };
  const issue = {
    type: "backgroundGap",
    sourceQuote: "顶针直接作用于透镜光学面时可能留下印痕",
    suggestionQuote: "透镜与动模间若存在真空吸附，顶出阻力可能增大。",
    reason: "可进一步说明顶出阻力增大时，顶针施力增加可能加重光学面的压痕。",
  };
  tool.queue.push(candidate, { blockingIssues: [issue] }, candidate, { blockingIssues: [issue] });
  const suggestion = await tool.buildDisclosureSectionSuggestion({ section: "techBackground", userDraft, technicalSolution });
  assert.equal(suggestion.content, text);
  assert.deepEqual(suggestion.optimizationReviewNotes, [{ quote: issue.suggestionQuote, reason: issue.reason }]);
  assert.equal(tool.calls(), 4);
});
test("已定位的实质冲突不会被混入的肯定说明抵消", async () => {
  const tool = loadOptimizer();
  const text = "提高风扇转速。";
  const draft = "提高水泵转速。";
  const candidate = { approved: true, issues: [], paragraphs: [{ text }] };
  const review = { blockingIssues: [
    { type: "changedFact", sourceQuote: draft, suggestionQuote: text, reason: "将调节对象由水泵改为风扇" },
    { type: "changedFact", sourceQuote: draft, suggestionQuote: text, reason: "只是措辞修改，可接受；未发现新增技术内容。" },
  ] };
  tool.queue.push(candidate, review, candidate, review);
  await assert.rejects(tool.optimizeDisclosureSection({ ...input, userDraft: draft }),
    /未通过技术事实复核：将调节对象由水泵改为风扇.*已保留用户原稿/);
  assert.equal(tool.calls(), 4);
});
test("章节建议的指代和因果衔接不清时，根据已知关系调整论述顺序", async () => {
  const tool = loadOptimizer();
  const userDraft = "增加循环流量有助于减小模组温差。温差增大时，控制器提高水泵转速以增加循环流量。";
  const unclear = "这有助于减小模组温差。温差增大时，控制器提高水泵转速以增加循环流量。";
  const revised = "温差增大时，控制器提高水泵转速以增加循环流量，从而有助于减小模组温差。";
  const reason = "把提高水泵转速及增加循环流量放在效果前面，明确“这”的指代。";
  tool.queue.push(
    { approved: true, issues: [], paragraphs: [{ text: unclear }] },
    { blockingIssues: [{
      type: "coherenceGap", sourceQuote: "增加循环流量有助于减小模组温差。",
      suggestionQuote: "这有助于减小模组温差。", reason,
    }] },
    { approved: true, issues: [], paragraphs: [{ text: revised }] },
    { blockingIssues: [] },
  );
  assert.equal(await tool.optimizeDisclosureSection({
    ...input, userDraft,
    technicalSolution: original + "温差增大时，控制器提高水泵转速以增加循环流量。",
  }), revised);
  assert.equal(tool.calls(), 4);
  assert.deepEqual(JSON.parse(tool.requests[2].messages[1][1]).previousReviewIssues, [reason]);
});
test("合并调用后相关性拒绝仍丢弃正文，空优化结果也不能作为成功建议返回", async () => {
  let tool = loadOptimizer();
  tool.queue.push({
    approved: false,
    issues: ["汽车外壳结构与电池温控无关"],
    paragraphs: [{ text: "不可泄露的无关建议" }],
  }, { approved: false, issues: ["汽车外壳结构与电池温控无关"], paragraphs: [] });
  await assert.rejects(
    tool.optimizeDisclosureSection(input),
    /与核心技术方案不相关/,
  );
  assert.equal(tool.calls(), 2);
  tool = loadOptimizer();
  tool.queue.push({ approved: true, issues: [], paragraphs: [] });
  await assert.rejects(tool.optimizeDisclosureSection(input), /未返回有效内容/);
  assert.equal(tool.calls(), 1);
});
test("上传的章节只提取逐字原文；伪造引文、AI空章补丁以及手动清空后的旧材料均被拒绝", () => {
  const state = initialState();
  state.sources.push({
    id: "file",
    label: "用户材料.docx",
    text: "现有水泵控制响应不足。",
  });
  const raw = {
    section: "techBackground",
    content: state.sources[0].text,
    sourceQuotes: [{ sourceId: "file", quote: state.sources[0].text }],
    reason: "逐字原稿",
  };
  const extracted = applyExtractedUserChapters(state, result([raw]));
  assert.equal(getUserChapter(extracted, "techBackground"), raw.content);
  assert.equal(
    applyExtractedUserChapters(state, result([{ ...raw, content: "新增算法" }]))
      .sections.techBackground,
    "",
  );
  assert.equal(
    applyModelResult(
      state,
      result([
        {
          section: "beneficialEffects",
          content: "AI代写内容",
          reason: "自行生成",
        },
      ]),
      command("draft"),
    ).sections.beneficialEffects,
    "",
  );
  const cleared = saveDisclosureWritingStep(
    extracted,
    command("save-step", { sections: { techBackground: "" } }),
  );
  assert.equal(
    applyExtractedUserChapters(cleared, result([raw])).sections.techBackground,
    "",
  );
});
test("章节建议需用户确认，核心方案修改后删除旧章节建议", () => {
  const state = initialState();
  state.sections.technicalSolution = original;
  state.sections.beneficialEffects = input.userDraft;
  state.sources = ["technicalSolution", "beneficialEffects"].map((section) => ({
    id: section,
    label: `用户编辑：${section}`,
    text: state.sections[section],
  }));
  const next = applyModelResult(
    state,
    result([
      {
        section: "beneficialEffects",
        content: "有助于及时调节水泵转速。",
        reason: "合理补充",
      },
    ]),
    command("revise", { section: "beneficialEffects" }),
  );
  assert.equal(next.sections.beneficialEffects, input.userDraft);
  assert.equal(next.suggestions.length, 1);
  next.sections.protectionPoints = "温度采集和泵速控制关系。";
  next.sources.push({
    id: "protection",
    label: "用户编辑：protectionPoints",
    text: next.sections.protectionPoints,
  });
  const another = applyModelResult(
    next,
    result([
      {
        section: "protectionPoints",
        content: "温度传感器与控制器之间的连接及水泵调节关系。",
        reason: "归纳已有特征",
      },
    ]),
    command("revise", { section: "protectionPoints" }),
  );
  assert.equal(
    another.suggestions.length,
    2,
    "局部优化不能清除其他章节未采用的建议",
  );
  const changed = saveDisclosureWritingStep(
    another,
    command("save-step", {
      solutionBlocks: [
        {
          id: "solution",
          content: "采集温度，由控制器向风扇输出控制信号并调节风速。",
        },
      ],
    }),
  );
  assert.deepEqual(changed.suggestions.map(s => s.content), another.suggestions.map(s => s.content));
  assert.ok(changed.suggestions.every(s => s.needsReview), "技术方案变动后其他章节的建议应保留并提示复核");
});
