require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {evidenceCatalog, compactEvidenceCatalog, createEvidenceResolver, hydrateFeatureEvidence} = require("../../src/modules/report/server/services/disclosure-feature-extraction/compact-evidence.ts");
const {identifyTechnicalUnits} = require("../../src/modules/report/server/services/disclosure-feature-extraction/technical-units.ts");
const {prepareFeatureExtractionPlan} = require("../../src/modules/report/server/feature-search-plan.ts");

test("按来源分组只压缩包装，完整保留表格/重复段落/跨句顺序及条件", () => {
  const blocks=[{id:"表1行1",text:"温度超过35℃时启动水泵。流量为2至5升/分。"},{id:"表1行2",text:"温度低于20℃时关闭水泵。"},{id:"再次引用",text:"温度超过35℃时启动水泵。流量为2至5升/分。"}];
  const catalog=evidenceCatalog(blocks);
  const compact=compactEvidenceCatalog(catalog);
  const restored=compact.sentences.map(([id,sourceIndex,text])=>({id,sourceId:compact.sources[sourceIndex],text}));
  assert.deepEqual(restored,catalog);
  assert.equal(restored.length,5);
});

test("短编号和旧对象编号得到相同完整原文，非法编号不猜测", async () => {
  const blocks=[{id:"S1",text:"采集电池温度。温度超过35℃后开启水泵。"}];
  let call=0;
  const results=[];
  for(const references of [["E1","E2"],[{referenceId:"E1"},{referenceId:"E2"}]]) {
    const result=await identifyTechnicalUnits(blocks[0].text,blocks,{},async(prompt,schema)=>{
      call++;assert.match(prompt,/不把句子或来源分组当作技术单元边界/);
      return schema.parse({units:[{text:"基于电池温度反馈的水泵启停控制机制",references}]});
    });
    results.push(result);
  }
  assert.equal(call,2);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].units[0].references.map(r=>r.quote).join(""),blocks[0].text);
  const missing=await identifyTechnicalUnits(blocks[0].text,blocks,{},async(_prompt,schema)=>schema.parse({units:[{text:"电池温度反馈水泵控制机制",references:["E1","E999"]}]}));
  assert.ok(missing.warnings.some(w=>w.includes("无法定位的证据编号")));
});

test("新格式走完两阶段，参数/条件/关系和表格来源完整保留，不新增模型调用", async () => {
  const text="温度传感器采集电池温度。温度超过35℃时控制器开启水泵，流量为2至5升/分。控制器将温度信号传输至显示器。";
  const input={inventionName:"电池温控",technicalField:"热管理",technicalProblem:"",beneficialEffects:"",backgroundTechnology:"",technicalSolution:text,protectionPoints:"",sourceBlocks:[{id:"S1",text,locator:"表1行1",tableContext:{tableId:"T1",row:1,column:1}}],ipcSuggestions:[],searchKeywords:[],keyTechnicalFeatures:[],sourceTextLength:text.length};
  let calls=0;
  const result=await prepareFeatureExtractionPlan(input,async(prompt,schema)=>{
    calls++;
    assert.match(prompt,/sentences/);assert.match(prompt,/tableCoordinates/);
    if(prompt.startsWith("第一阶段：")) return schema.parse({units:[{text:"基于电池温度反馈的水泵流量调节机制",references:["E1","E2"]},{text:"电池温度信号传输与显示机制",references:["E3"]}]});
    return schema.parse({features:[{text:"基于电池温度反馈的水泵流量调节机制",hierarchyLevel:"L1",unitIds:["U1"]},{text:"电池温度信号传输与显示机制",hierarchyLevel:"L1",unitIds:["U2"]}],relations:[{from:1,to:2,description:"温度信号送往显示器",references:["E3"]}]});
  });
  assert.equal(calls,2);
  assert.equal(result.targetStructure.technicalUnitReview.units.length,2);
  assert.equal(result.targetStructure.technicalUnitReview.issues.length,0);
  assert.equal(result.targetStructure.features[0].citations.map(ref=>ref.quote).join(""),text.split("。").slice(0,2).join("。")+"。");
  assert.equal(result.targetStructure.relations[0].citations[0].quote,"控制器将温度信号传输至显示器。");
});

test("关系引用不会由端点自动拼接，无法定位的新编号保留为待核验", () => {
  const catalog=evidenceCatalog([{id:"S1",text:"传感器采集温度。"}]);
  const value=hydrateFeatureEvidence({features:[{text:"温度采集",unitIds:["U1"]}],relations:[{from:1,to:1,references:["E999"]}]},[{id:"U1",references:createEvidenceResolver(catalog)(["E1"])}],catalog);
  assert.deepEqual(value.relations[0].references,["E999"]);
});

test("DeepSeek SDK以短编号完成两阶段提取和一次独立核验", async t => {
  for(const [key,value] of Object.entries({OPENAI_STRUCTURED_MODEL:"deepseek:671b",OPENAI_STRUCTURED_BASE_URL:"http://mock.invalid/v1",OPENAI_STRUCTURED_API_KEY:"synthetic",AI_TEXT_MODEL_FAMILY:"auto",AI_STRUCTURED_OUTPUT_MODE:"auto",DEEPSEEK_JSON_THINKING:"auto"})) {
    const previous=process.env[key];process.env[key]=value;
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  const responses = [
    { units: [{ text: "基于电池温度反馈的水泵启停控制机制", references: ["E1", "E2"] }] },
    { features: [{ text: "基于电池温度反馈的水泵启停控制机制", hierarchyLevel: "L1", unitIds: ["U1"] }] },
    { updates: [], additions: [], removals: [], addedRelations: [] },
  ];
  let calls=0;
  t.mock.method(globalThis,"fetch",async(_url,init)=>{
    const result = responses[calls++];
    const body=JSON.parse(init.body);
    assert.equal(body.response_format.type,"json_object");
    assert.equal(body.tools,undefined);
    assert.ok(result);
    assert.match(JSON.stringify(body.messages), /技术描述标准/);
    return new Response(JSON.stringify({id:"synthetic",object:"chat.completion",created:0,model:body.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify(result)},finish_reason:"stop"}]}),{headers:{"content-type":"application/json"}});
  });
  const text="温度传感器采集电池温度。温度超过35℃时控制器开启水泵。";
  const result=await prepareFeatureExtractionPlan({inventionName:"电池温控",technicalField:"热管理",technicalProblem:"",beneficialEffects:"",backgroundTechnology:"",technicalSolution:text,protectionPoints:"",sourceBlocks:[{id:"S1",text,locator:"段落1"}],ipcSuggestions:[],searchKeywords:[],keyTechnicalFeatures:[],sourceTextLength:text.length});
  assert.equal(calls,responses.length);
  assert.ok(!result.warnings.some(warning => warning.startsWith("技术特征质量核验未完成")));
  assert.equal(result.targetStructure.features[0].citations.map(c=>c.quote).join(""),text);
});
