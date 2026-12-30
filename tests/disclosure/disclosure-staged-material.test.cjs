require('../helpers/register.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {initialState,commandSchema}=require('../../src/modules/disclosure/contracts.ts');
const {extractDisclosureSections}=require('../../src/modules/disclosure/domain/material-sections.ts');
const {saveDisclosureWritingStep}=require('../../src/modules/disclosure/domain/writing-flow.ts');
const {getUserTechnicalSolution}=require('../../src/modules/disclosure/domain/technical-solution-policy.ts');
function fixture(assess = async () => ({ completeness: { level: "complete", reason: "配合方式已明确。", missingItems: [] } })) {
  let current={state:initialState(),version:0,id:crypto.randomUUID()};
  const reviews = [];
  let organized=0, visual=0;
  let mutate=()=>{};
  const pages=[{page:1,nativeText:'发明名称：电池温度控制装置\n联系人：张三\n技术领域：电池冷却控制\n申请类型：发明\n技术背景：现有水泵不能随温度变化调节。\n技术方案：温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。'.repeat(2)}];
  const original=Module._load;
  const filename=require.resolve('../../src/modules/disclosure/server/staged-material.ts');
  delete require.cache[filename];
  Module._load=function(name,...args) {
    if(name==='./chapter-review') return {reviewChapterState:async state=>{reviews.push(getUserTechnicalSolution(state));return assess(state);}};
    if(name==='./task-service') return {
      getDisclosureTask:async()=>structuredClone(current),
      claimDisclosure:async(_r,_id,command)=>command.baseVersion===current.version?structuredClone(current):null,
      commitDisclosure:async(_r,_id,_command,state)=>{current={...current,state,version:current.version+1};return structuredClone(current);},
      cancelDisclosure:async()=>{},
    };
    if(name==='./services/material-organization/service') return {organizeDisclosureMaterials:async({state})=>{organized++;mutate();return extractDisclosureSections(state);}};
    if(name==='./services/disclosure-parse/page-renderer') return {renderDisclosurePages:async()=>pages};
    if(name==='./services/disclosure-parse/multimodal-parser') return {canReuseNativeText:page=>!!page.nativeText,recognizeDisclosurePage:async()=>{visual++;return {blocks:[{kind:'text',text:'发明名称：扫描件装置'}]};}};
    return original.call(this,name,...args);
  };
  let service;
  try {service=require(filename);} finally {Module._load=original;}
  const command=()=>commandSchema.parse({operationId:crypto.randomUUID(),baseVersion:current.version,action:'message',message:'导入原文',source:{id:crypto.randomUUID(),label:'附件.docx',text:pages[0].nativeText||'扫描件装置'}});
  return {service,pages,command,reviews,current:()=>current,counts:()=>({organized,visual}),mutate:fn=>{mutate=()=>fn(current.state);}};
}
test("只评估新提取的技术方案，未完整或评估异常都保留原文、来源和其他章节", async () => {
  const text = "棘爪与棘轮啮合，限制卷筒反转。";
  for (const level of ["complete", "partial", "vague", "failed"]) {
    const f = fixture(async () => {
      if (level === "failed") throw new Error("private upstream");
      return { completeness: { level, reason: "止转配合。", missingItems: level === "complete" ? [] : ["如何复位？"] } };
    });
    const command = f.command();
    command.source.text = "技术背景\n新背景。\n核心技术方案\n" + text + "\n有益效果\n新效果。\n保护点\n新保护点。";
    const old = f.current().state;
    Object.assign(old.sections, { techBackground: "原背景", beneficialEffects: "已有作用", protectionPoints: "现有保护点" });
    old.suggestions = [{ section: "beneficialEffects", content: "原优化建议", reason: "建议" }];
    const {state} = await f.service.importPreparedMaterial("owner", f.current().id, command, false, undefined, ["technicalSolution"]);
    assert.deepEqual(f.reviews, [text]);
    assert.deepEqual(state.sections, { ...old.sections, technicalSolution: text });
    assert.equal(state.suggestions[0].content, "原优化建议");
    assert.equal(state.solutionBlocks[0].content, text);
    assert.equal(getUserTechnicalSolution(state), text);
    assert.deepEqual(state.technicalSolutionQuotes, [{ sourceId: command.source.id, quote: text }]);
    assert.equal(state.materialExtractionIssue, null);
    assert.equal(state.problemDetection, undefined);
    const message = state.messages.at(-1).text;
    assert.doesNotMatch(message, /空泛|private upstream|未提取到/);
    if (level === "failed") {
      assert.match(message, /保留.*评估暂未完成/);
      assert.match(state.chapterReview.result.error, /评估暂未完成/);
    } else {
      assert.equal(state.chapterReview.result.completeness.level, level);
      assert.match(message, level === "complete" ? /基本完整/ : /如何复位/);
    }
  }
});
test('文字附件先读取基本信息，不调用逐页视觉模型及全章整理',async()=>{
  const f=fixture();
  const text=await f.service.readBasicMaterial('附件.docx',Buffer.from('fixture'));
  const command=f.command();command.source.text=text;
  const next=await f.service.importPreparedMaterial('owner',f.current().id,command,true);
  assert.equal(next.state.sections.inventionName,'电池温度控制装置');
  assert.equal(next.state.sections.technicalSolution,'');
  assert.equal(next.state.sections.techBackground,'');
  assert.deepEqual(f.counts(),{organized:0,visual:0});
  assert.equal(f.reviews.length, 0);
});
test('后台提取期间的用户编辑、所在步骤均保留，同一材料不会重复导入',async()=>{
  const f=fixture(), command=f.command();
  f.mutate(state=>{state.sections.inventionName='用户自行填写的名称';state.writingStep=2;state.sections.techBackground='用户已经填写的背景';});
  const next=await f.service.importPreparedMaterial('owner',f.current().id,command);
  assert.equal(next.state.sections.inventionName,'用户自行填写的名称');
  assert.equal(next.state.sections.techBackground,'用户已经填写的背景');
  assert.equal(next.state.writingStep,2);
  assert.match(next.state.sections.technicalSolution,/温度传感器/);
  const count=next.state.sources.length;
  const repeated=await f.service.importPreparedMaterial('owner',f.current().id,command);
  assert.equal(repeated.state.sources.length,count);
  assert.equal(f.counts().organized,1);
  assert.equal(f.reviews.length,1);
});
test('按勾选范围覆盖手填内容，未选、缺失和并发编辑的文字均保留',async()=>{
  const f=fixture(), command=f.command();
  command.source.text=command.source.text.slice(0,command.source.text.length/2);
  f.current().state=saveDisclosureWritingStep(f.current().state,{
    action:'save-step',operationId:crypto.randomUUID(),writingStep:0,
    sections:{inventionName:'旧名称',applicationType:'实用新型',contactPerson:'原联系人',
      techBackground:'旧背景',technicalSolution:'手填方案',protectionPoints:'手填保护点'},
  });
  f.mutate(state=>{state.sections.contactPerson='导入期间修改的联系人';});
  const targets=['inventionName','applicationType','techBackground','technicalSolution','protectionPoints'];
  const {state}=await f.service.importPreparedMaterial('owner',f.current().id,command,false,undefined,targets);
  assert.equal(state.sections.inventionName,'电池温度控制装置');
  assert.equal(state.sections.applicationType,'发明');
  assert.match(state.sections.techBackground,/现有水泵/);
  assert.match(state.sections.technicalSolution,/温度传感器/);
  assert.equal(getUserTechnicalSolution(state),state.sections.technicalSolution);
  assert.equal(state.solutionBlocks[0].content,state.sections.technicalSolution);
  assert.equal(state.sections.contactPerson,'导入期间修改的联系人');
  assert.equal(state.sections.technicalField,'');
  assert.equal(state.sections.protectionPoints,'手填保护点');
  assert.match(state.messages.at(-1).text,/未提取到.*保护点.*保留原文/);
});
test('只提取基本信息时不导入其他章节、引文和附图',async()=>{
  const f=fixture(), command=f.command();
  command.source.text='发明名称：测试设备\n联系人：张三\n技术方案：温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。';
  command.images=[{id:crypto.randomUUID(),name:'附图.png',caption:'附图',detection:'pending',reason:''}];
  const {state}=await f.service.importPreparedMaterial('owner',f.current().id,command,false,undefined,['contactPerson']);
  assert.deepEqual(state.sections,{...initialState().sections,contactPerson:'张三'});
  assert.equal(state.images.length,0);
  assert.equal(state.technicalSolutionQuotes?.length||0,0);
  assert.equal(state.sources.some(source=>source.label.startsWith('用户材料：')),false);
  assert.equal(f.reviews.length, 0);
});
test('只提取附图时保留旧图和所有字段',async()=>{
  const f=fixture(), command=f.command();
  const image={id:crypto.randomUUID(),name:'已有.png',caption:'主视图',detection:'pending',reason:''};
  f.current().state.images.push(image);
  f.current().state.sections.inventionName='初始名称';
  const sections=structuredClone(f.current().state.sections);
  command.source.text='';
  command.images=[{...image,id:crypto.randomUUID(),name:'新增.png',caption:'俯视图'}];
  const {state}=await f.service.importPreparedMaterial('owner',f.current().id,command,false,undefined,['images']);
  assert.deepEqual(state.sections,sections);
  assert.deepEqual(state.images.map(item=>item.caption),['主视图','俯视图']);
  assert.equal(state.messages.at(-1).text,'新增 1 张附图。');
});
test('扫描件初始阶段仅识别前两页，不等待后续所有页面',async()=>{
  const f=fixture();
  f.pages.splice(0,f.pages.length,...Array.from({length:8},(_,i)=>({page:i+1})));
  assert.match(await f.service.readBasicMaterial('扫描.pdf',Buffer.from('fixture')),/扫描件装置/);
  assert.equal(f.counts().visual,2);
});
test('先保存正文，图示阶段可更新同一附件的自动提取章节，保留手动填写',async()=>{
 const f=fixture(),early=f.command();early.source.id='job:text';
 const first=await f.service.importPreparedMaterial('owner',f.current().id,early);
 assert.match(first.state.sections.technicalSolution,/温度传感器/);
 const final=f.command();final.source.text+='\n技术方案：控制器连接显示模块，显示模块显示电池温度。';
 const next=await f.service.importPreparedMaterial('owner',f.current().id,final,false,early.source.id);
 assert.match(next.state.sections.technicalSolution,/显示模块/);
 assert.ok(next.state.sources.some(s=>s.id===early.source.id));
 assert.equal(f.reviews.length,1);
 assert.match(f.reviews[0],/显示模块/);
});
test('原文存在章节但没有成功填入时，必须标记提取未完成而非成功',async()=>{
 const f=fixture(),command=f.command();
 command.source.text='背景技术\n'+ '现有系统不能随温度变化调整冷却流量。'.repeat(1500);
 const next=await f.service.importPreparedMaterial('owner',f.current().id,command);
 assert.equal(next.state.sections.techBackground,'');
 assert.match(next.state.materialExtractionIssue.message,/技术背景原文存在但未填入/);
 assert.match(next.state.messages.at(-1).text,/未完成/);
});
