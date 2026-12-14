require("../helpers/register.cjs");
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {evidenceProblems,evidenceBlocks,mergeEvidenceRepair}=require("../../src/modules/report/server/services/document-relevance-classification/evidence-reliability.ts");
const refs=[{id:"D1",claims:"温度传感器采集温度。控制器调节水泵。",description:"",drawings:""},{id:"D2",claims:"雷达采集轨迹。",description:"",drawings:""}];
const valid={id:"D2",disclosures:[{featureId:"F1",disclosureStatus:"NOT_FOUND",evidenceText:""}],relationDisclosures:[]};
test("编号字符串及边界空白可自动恢复真实引用，无效和跨文献编号仍拒绝并说明原因",()=>{
 const {hydrateEvidence}=require("../../src/modules/report/server/services/document-relevance-classification/evidence-reliability.ts");
 const one=[refs[0]];
 const row=ids=>hydrateEvidence({documents:[{id:"D1",disclosures:[{featureId:"F1",disclosureStatus:"EXPLICIT",evidenceIds:ids}]}]},one);
 for(const ids of [" ED1:claims:0 ",[" ED1:claims:0 "]]){
  const result=row(ids);assert.equal(result.documents[0].disclosures[0].evidenceText,refs[0].claims);
  assert.deepEqual(evidenceProblems(result,one,["F1"],[]),[]);
 }
 for(const [ids,reason] of [[[],/未返回原文片段编号/],["E1",/不是输入提供的编号/],["ED2:claims:0",/不属于当前文献/],["ED1:claims:999",/未在当前文献原文片段中找到/]]){
  const issues=evidenceProblems(row(ids),one,["F1"],[]);assert.equal(issues.length,1);assert.match(issues[0].issues[0].reason,reason);
 }
});
test("不连续完整引用提示具体原因，部分披露可保留独立片段而不拼接",()=>{
 const {hydrateEvidence}=require("../../src/modules/report/server/services/document-relevance-classification/evidence-reliability.ts");
 const one=[{...refs[0],claims:"甲".repeat(900)}];
 const build=status=>hydrateEvidence({documents:[{id:"D1",disclosures:[{featureId:"F1",disclosureStatus:status,evidenceIds:["ED1:claims:0","ED1:claims:600"]}]}]},one);
 assert.match(evidenceProblems(build("EXPLICIT"),one,["F1"],[])[0].issues[0].reason,/不连续/);
 const partial=build("PARTIAL");assert.deepEqual(evidenceProblems(partial,one,["F1"],[]),[]);
 assert.equal(partial.documents[0].disclosures[0].supplementalEvidence.length,1);
});
test("原始重复、遗漏和PARTIAL无效引用均在归并前检出",()=>{
 for(const rows of [[],[{featureId:"F1",disclosureStatus:"PARTIAL",sourceType:"claims",evidenceText:"温度……水泵"}],Array(2).fill({featureId:"F1",disclosureStatus:"NOT_FOUND"})]){
  const problems=evidenceProblems({documents:[{id:"D1",disclosures:rows,relationDisclosures:[]},valid]},refs,["F1"],[]);
  assert.deepEqual(problems.map(p=>p.documentId),["D1"]);assert.deepEqual(problems[0].featureIds,["F1"]);
 }
});
test("程序按原文片段恢复引用，已有效文献对象完全保留",()=>{
 const raw={documents:[{id:"D1",disclosures:[],relationDisclosures:[]},valid]};const blocks=evidenceBlocks(refs);
 const patch={documents:[{id:"D1",disclosures:[{featureId:"F1",disclosureStatus:"EXPLICIT",evidenceIds:[blocks[0].id],evidenceText:"忽略模型自造的正文"}]}]};
 const result=mergeEvidenceRepair(raw,patch,evidenceProblems(raw,refs,["F1"],[]),refs,blocks);
 assert.equal(result.documents[0].disclosures[0].evidenceText,refs[0].claims);
 assert.equal(result.documents[1],valid);assert.deepEqual(evidenceProblems(result,refs,["F1"],[]),[]);
});
test("拒绝跨文献、非连续、伪造片段编号，不能绕过来源核验",()=>{
 const extended=[{...refs[0],claims:"甲".repeat(2800)},refs[1]];const blocks=evidenceBlocks(extended);
 const raw={documents:[{id:"D1",disclosures:[],relationDisclosures:[]},valid]};const problems=evidenceProblems(raw,extended,["F1"],[]);
 for(const evidenceIds of [[blocks.at(-1).id],[blocks[0].id,blocks[2].id],["伪造"]]){
  const result=mergeEvidenceRepair(raw,{documents:[{id:"D1",disclosures:[{featureId:"F1",disclosureStatus:"EXPLICIT",evidenceIds}]}]},problems,extended,blocks);
  assert.equal(evidenceProblems(result,extended,["F1"],[]).length,1);
 }
});
test("允许诚实返回未找到，不为补齐矩阵而制造披露",()=>{
 const raw={documents:[]};const result=mergeEvidenceRepair(raw,{documents:refs.map(r=>({id:r.id,disclosures:[{featureId:"F1",disclosureStatus:"NOT_FOUND",evidenceIds:[]}],relationDisclosures:[]}))},evidenceProblems(raw,refs,["F1"],[]),refs,evidenceBlocks(refs));
 assert.deepEqual(evidenceProblems(result,refs,["F1"],[]),[]);assert.equal(result.documents[0].disclosures[0].evidenceText,"");
});

const {ChatOpenAI}=require("@langchain/openai");
const {classifyDocumentsRelevance}=require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
async function pipeline(mock){
 const original=ChatOpenAI.prototype.invoke;
 ChatOpenAI.prototype.invoke=async prompt=>mock(String(prompt));
 try{return await classifyDocumentsRelevance("温度传感器采集温度并由控制器调节水泵的完整技术方案",[{...refs[0],abstract:"温控",availableSections:["claims"]}],undefined,new Map([["D1",{id:"D1",proceed:true,reason:"直接分析",matchedFeatureIds:[]}]]),[{id:"F1",text:"温度传感器与水泵控制",importance:"KEY",isInnovation:false}]);}
 finally{ChatOpenAI.prototype.invoke=original;}
}
const reply=value=>({content:JSON.stringify(value),response_metadata:{finish_reason:"stop"}});
const facts=()=>({features:[],documents:[{id:"D1",confidence:"高",materiallyRelevant:true,sameCoherentSolution:true,relationshipsPreserved:true,sequencePreserved:true,parameterLimitsPreserved:true,reviewNote:"同一实施方案",disclosures:[{featureId:"F1",disclosureStatus:"EXPLICIT",sourceType:"claims",evidenceText:refs[0].claims}],relationDisclosures:[]}],combinations:[]});
test("语义核查要求识别相似表达，部分对应的真实证据传给B/C且不计完整覆盖", async () => {
 const calls=[];
 const [result]=await pipeline(prompt=>{
  if(prompt.includes("你是专利技术特征证据提取员")){
   calls.push("A");assert.match(prompt,/不按字面关键词匹配/);assert.match(prompt,/输出前在本次请求内复查每个NOT_FOUND/);
   const value=facts();value.documents[0].disclosures[0].disclosureStatus="PARTIAL";return reply(value);
  }
  if(prompt.includes("你是专利类型判断智能体 B")){
   calls.push("B");assert.match(prompt,/PARTIAL/);
   return reply({relationships:[{documentId:"D1",relation:"A",judgmentPath:"A_BACKGROUND",combinationDocumentIds:[],reason:"相关温控技术",aRelevanceReason:"温度采集与水泵调节的技术关联",xNoveltyEvaluated:true,xInventivenessEvaluated:true,yEvaluated:true,analysisScope:"本次单篇",unresolvedKeyIssues:[],yCombinationAnalysis:{status:"NOT_SUPPORTED",reason:"本次范围内无有效组合"}}]});
  }
  calls.push("C");return reply({verdicts:[{documentId:"D1",answer:"yes"}]});
 });
 assert.deepEqual(calls,["A","B","C"]);assert.equal(result.category,"A");assert.equal(result.metrics.coverageRate,0);
});
test("完整流水线自动修复重复编号及拼接引用，再交给B/C，不重复分析正确项目",async()=>{
 const calls=[];
 const result=await pipeline(prompt=>{
  if(prompt.includes("你是专利技术特征证据提取员")){calls.push("A");const a=facts();a.documents[0].disclosures=Array(2).fill({featureId:"F1",disclosureStatus:"EXPLICIT",sourceType:"claims",evidenceText:"温度……水泵"});return reply(a);}
  if(prompt.includes("你是证据局部修复员")){calls.push("repair");return reply({documents:[{id:"D1",disclosures:[{featureId:"F1",disclosureStatus:"EXPLICIT",evidenceIds:["ED1:claims:0"]}]}]});}
  if(prompt.includes("你是专利类型判断智能体 B")){calls.push("B");assert.ok(prompt.includes(refs[0].claims));return reply({relationships:[{documentId:"D1",relation:"X",judgmentPath:"X_NOVELTY",combinationDocumentIds:[],reason:"同一完整方案"}]});}
  calls.push("C");return reply({verdicts:[{documentId:"D1",answer:"yes"}]});
 });
 assert.deepEqual(calls,["A","repair","B","C"]);assert.equal(result[0].category,"X");assert.deepEqual(result[0].ruleValidation.errors,[]);
});
test("修复仍缺少文献或编号时停止该文献分类，不显示比对完成",async()=>{
 const calls=[];
 const result=await pipeline(prompt=>{if(prompt.includes("你是专利技术特征证据提取员")){calls.push("A");return reply({features:[],documents:[],combinations:[]});}if(prompt.includes("你是证据局部修复员")){calls.push("repair");return reply({documents:[]});}throw new Error("不应调用B/C");});
 assert.deepEqual(calls,["A","repair"]);assert.equal(result[0].category,"REVIEW_REQUIRED");assert.match(result[0].reviewNote,/尚未完成逐项比对/);assert.equal(result[0].evidenceChain,undefined);
});

test("格式错误进入单篇修复，修复超时同时保留特征编号和失败原因", async () => {
  const calls = [];
  const [result] = await pipeline(prompt => {
    if (prompt.includes("你是专利技术特征证据提取员")) {
      calls.push("A");
      const value = facts();
      value.documents[0].disclosures[0].sourceType = "不存在的来源";
      delete value.documents[0].disclosures[0].evidenceText;
      return reply(value);
    }
    if (prompt.includes("你是证据局部修复员")) {
      calls.push("repair");
      assert.match(prompt, /原文引用无法核验/);
      throw Object.assign(new Error("request timed out"), { name: "TimeoutError" });
    }
    assert.fail("无有效证据时不能进入 B/C");
  });
  assert.deepEqual(calls, ["A", "repair"]);
  assert.equal(result.category, "REVIEW_REQUIRED");
  assert.match(result.conclusion, /特征 F1 原文引用无法核验/);
  assert.match(result.conclusion, /局部修复未完成：模型请求超时/);
});
test("截断的JSON即使可以解析也不接收，只重提一次完整事实",async()=>{
 let a=0;
 const result=await pipeline(prompt=>{if(prompt.includes("你是专利技术特征证据提取员")){a++;return a===1?{content:'{"features":[],"documents":[],"combinations":[]}',response_metadata:{finish_reason:"length"}}:reply(facts());}if(prompt.includes("你是专利类型判断智能体 B"))return reply({relationships:[{documentId:"D1",relation:"X",judgmentPath:"X_NOVELTY",combinationDocumentIds:[],reason:"同一完整方案"}]});return reply({verdicts:[{documentId:"D1",answer:"yes"}]});});
 assert.equal(a,2);assert.equal(result[0].category,"X");
});

test("首轮逐篇提取，不重发整批或已超时请求，保留成功文献",async()=>{
 const original=ChatOpenAI.prototype.invoke;const attempts=[];
 ChatOpenAI.prototype.invoke=async prompt=>{
  prompt=String(prompt);
  if(prompt.includes("你是专利技术特征证据提取员")){
   const batch=prompt.includes('"id":"D1"')&&prompt.includes('"id":"D2"');
   const id=batch?"batch":prompt.includes('"id":"D2"')?"D2":"D1";attempts.push(id);
   if(id!=="D1") throw Object.assign(new Error("request timed out"),{name:"TimeoutError"});
   return reply(facts());
  }
  if(prompt.includes("你是专利类型判断智能体 B"))return reply({relationships:[{documentId:"D1",relation:"X",judgmentPath:"X_NOVELTY",combinationDocumentIds:[],reason:"同一完整方案"}]});
  return reply({verdicts:[{documentId:"D1",answer:"yes"}]});
 };
 try{
  const result=await classifyDocumentsRelevance("温度传感器采集温度并由控制器调节水泵的完整技术方案",refs.map(r=>({...r,abstract:"温控",availableSections:["claims"]})),undefined,new Map(refs.map(r=>[r.id,{id:r.id,proceed:true,reason:"直接分析",matchedFeatureIds:[]}])),[{id:"F1",text:"温度传感器与水泵控制",importance:"KEY",isInnovation:false}]);
  assert.deepEqual(attempts,["D1","D2"]);
  assert.equal(result[0].category,"X");
  assert.equal(result[1].category,"REVIEW_REQUIRED");assert.match(result[1].reviewNote,/模型请求超时/);
 }finally{ChatOpenAI.prototype.invoke=original;}
});

test("前端对未完成分析展示具体失败原因，不暴露内部候选状态",()=>{
 const React=require("react"),{renderToStaticMarkup}=require("react-dom/server");
 const {ReportClassificationValidation}=require("../../src/modules/report/components/report-classification-validation.tsx");
 const html=renderToStaticMarkup(React.createElement(ReportClassificationValidation,{result:{category:"REVIEW_REQUIRED",candidateCategory:"REVIEW_REQUIRED",riskFlags:["CLASSIFICATION_INCOMPLETE"],conclusion:"证据提取重试失败，尚未完成比对。"}}));
 assert.match(html,/分析未完成/);assert.match(html,/证据提取重试失败/);assert.ok(!html.includes("模型候选：REVIEW_REQUIRED"));
});
