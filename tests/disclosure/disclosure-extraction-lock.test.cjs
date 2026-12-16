require('../helpers/register.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const fs=require('node:fs');
const ts=require('typescript');
const vm=require('node:vm');
const {initialState}=require('../../src/modules/disclosure/contracts.ts');
const {extractionStepReady,extractionSectionReady,isExtractionPending}=require('../../src/modules/disclosure/domain/extraction-readiness.ts');
function route(status,progress){
 let executed=0;
 const file=require.resolve('../../app/api/agent/disclosures/[id]/route.ts');delete require.cache[file];
 const original=Module._load;
 Module._load=function(name,...args){
  if(name==='@/modules/conversations/server/anonymous-session')return {getAnonymousResourceId:async()=> 'owner'};
  if(name==='@/modules/disclosure/server/staged-material')return {materialJob:async()=>status?{status,progress}:null};
  if(name==='@/modules/disclosure/server/task-service')return {getDisclosureTask:async()=>({state:initialState()})};
  if(name==='@/modules/disclosure/server/runtime')return {executeDisclosure:async()=>{executed++;return {id:'test'};}};
  return original.call(this,name,...args);
 };
 try{return {api:require(file),executed:()=>executed};}finally{Module._load=original;}
}
test('材料等待或提取中禁止保存与AI修改，完成或失败后恢复',async()=>{
 for(const status of ['pending','running','done','failed',null]){
  for(const action of ['save-step','revise']){
   const r=route(status);
   const command={action,operationId:crypto.randomUUID(),baseVersion:0,section:'techBackground',sections:{techBackground:'修改背景'},message:'优化背景'};
   const response=await r.api.POST(new Request('http://localhost/api/task',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command)}),{params:Promise.resolve({id:'11111111-1111-4111-8111-111111111111'})});
   const locked=['pending','running'].includes(status);
   assert.equal(response.status,locked?409:200);
   assert.equal(r.executed(),locked?0:1);
   if(locked)assert.match((await response.json()).error,/完成后可编辑/);
  }
 }
});
test('按范围提取时，即使已有文字也锁定勾选项，同一步的其他字段允许保存',async()=>{
 const state=initialState();
 state.sections.inventionName='已有的名称';
 const progress={phase:'visual',targets:['inventionName','beneficialEffects']};
 for(const status of ['pending','running','done','failed']){
  const job={status,progress},locked=isExtractionPending(job);
  assert.equal(extractionSectionReady(state,'inventionName',job),!locked);
  assert.equal(extractionStepReady(state,0,job),true);
  assert.equal(extractionStepReady(state,3,job),true);
  for(const section of ['inventionName','contactPerson','beneficialEffects','protectionPoints']){
   const r=route(status,progress);
   const command={action:'save-step',operationId:crypto.randomUUID(),baseVersion:0,sections:{[section]:'新内容'},message:''};
   const response=await r.api.POST(new Request('http://localhost/api/task',{method:'POST',body:JSON.stringify(command)}),{params:Promise.resolve({id:crypto.randomUUID()})});
   const blocked=locked&&progress.targets.includes(section);
   assert.equal(response.status,blocked?409:200);
   assert.equal(r.executed(),blocked?0:1);
  }
 }
});
test('查询附件状态时保持编辑，确认在提取的空白章节才限制编辑',()=>{
 const source=ts.createSourceFile('workspace.tsx',fs.readFileSync('src/modules/disclosure/components/disclosure-guided-workspace.tsx','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const names=new Set(['materialProgress','materialPending','operationBusy','materialBlocksEditing','working']);const declarations=[];
 function visit(node){if(ts.isVariableDeclaration(node)&&names.has(node.name.getText(source)))declarations.push(node.getText(source));ts.forEachChild(node,visit);}visit(source);
 const evaluate = (step, materialStatus) => {
   const ctx = vm.createContext({
     step, materialStatus, extractionStepReady, isExtractionPending,
     busy: false, cancellingTask: false, operation: { cancelling: false },
     task: { id: 'current', status: 'idle', state: initialState() },
   });
   const code = ts.transpileModule(declarations.map(value => 'var ' + value + ';').join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
   vm.runInContext(code, ctx);
   return ctx;
 };
 for (const status of [null, 'loading', 'pending', 'running', 'done', 'failed']) {
   const material = status && { taskId: 'current', progress: { status } };
   const basicInfo = evaluate(0, material);
   const background = evaluate(1, material);
   assert.equal(basicInfo.working, false, status);
   assert.equal(background.working, ['pending', 'running'].includes(status), status);
   assert.equal(background.operationBusy, false);
 }
 assert.equal(evaluate(1, { taskId: 'old', progress: { status: 'running' } }).working, false);
});
test('基本信息先解锁；正文完成后无需等待图片即可编辑和进入下一步',()=>{
 const state=initialState();
 assert.equal(extractionStepReady(state,0,{status:'running',progress:{phase:'text'}}),true);
 assert.equal(extractionStepReady(state,1,{status:'running',progress:{phase:'text'}}),false);
 for(const step of [0,1,2,3]) assert.equal(extractionStepReady(state,step,{status:'running',progress:{phase:'visual'}}),true);
 assert.equal(extractionStepReady(state,4,{status:'running',progress:{phase:'visual'}}),false);
});
