require('../helpers/register.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const {readDisclosureResponse}=require('../../src/modules/disclosure/client/response.ts');
const runtime=require('../../src/infrastructure/ai/runtime-config.ts');
function harness(){
 const text=fs.readFileSync('src/modules/disclosure/components/disclosure-guided-workspace.tsx','utf8');
 const source=ts.createSourceFile('workspace.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let expression;
 function walk(node){if(ts.isVariableDeclaration(node)&&node.name.getText(source)==='run'&&node.initializer?.getText(source).includes('runningOperation'))expression=node.initializer.getText(source);ts.forEachChild(node,walk);}walk(source);assert.ok(expression);
 let resolveRefresh;const busy=[],errors=[],tasks=[],finished=[];
 const current={id:'task',version:2,status:'idle'};
 const context={savePromise:{current:null},inFlight:{current:false},operationBusy:false,latest:{current:{task:current}},activeId:{current:'task'},
  setBusy:value=>busy.push(value),setError:value=>errors.push(value),setTask:value=>tasks.push(value),
  operation:{begin:()=>({id:'operation'}),finish:value=>finished.push(value)},isOperationAbort:error=>error?.name==='AbortError',
  create:()=>{throw Error('unexpected creation');},applyTask:()=>{},refreshList:async()=>{},AbortSignal,Error,
  readDisclosureResponse:async response=>response,
  fetch:()=>new Promise(resolve=>{resolveRefresh=resolve;})};
 vm.runInNewContext(ts.transpileModule('globalThis.run='+expression,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
 return {...context,busy,errors,tasks,finished,refresh:task=>resolveRefresh({task})};
}
test('动作失败后立即结束忙碌状态，状态刷新挂起也不阻塞finally',async()=>{
 const h=harness();await h.run(async()=>{throw Error('model timed out');});
 assert.deepEqual(h.busy,[true,false]);assert.equal(h.inFlight.current,false);assert.equal(h.finished.length,1);assert.equal(h.errors.at(-1),'model timed out');
 h.refresh({id:'task',version:3,status:'idle'});await new Promise(resolve=>setImmediate(resolve));assert.equal(h.tasks.length,1);
});
test('恢复查询的过期结果不得覆盖新操作或其他任务',async()=>{
 for(const mutate of [h=>{h.inFlight.current=true;},h=>{h.activeId.current='other';},h=>{h.latest.current.task={id:'task',version:10};}]){
  const h=harness();await h.run(async()=>{throw Error('failed');});mutate(h);h.refresh({id:'task',version:3,status:'idle'});await new Promise(resolve=>setImmediate(resolve));assert.equal(h.tasks.length,0);
 }
});
test('服务端原始超时错误转换为可理解提示，其他业务错误保持原样',async()=>{
 await assert.rejects(readDisclosureResponse(Response.json({error:'signal timed out'},{status:504})),/本次处理超时，原文稿已保留/);
 await assert.rejects(readDisclosureResponse(Response.json({error:'文稿版本已变化'},{status:409})),/文稿版本已变化/);
});
test('慢速交底书预算与客户端上限匹配，显式过长预算仍有十分钟封顶',t=>{
 const keys=['AI_RUNTIME_PROFILE','AI_DISCLOSURE_TIMEOUT_MS','REPORT_WORKFLOW_TIMEOUT_MS'],previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 t.after(()=>{for(const key of keys)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];});
 delete process.env.AI_DISCLOSURE_TIMEOUT_MS;process.env.AI_RUNTIME_PROFILE='standard';assert.equal(runtime.disclosureActionTimeoutMs(),180000);
 delete process.env.REPORT_WORKFLOW_TIMEOUT_MS;assert.equal(runtime.reportWorkflowTimeoutMs(),180000);
 process.env.AI_RUNTIME_PROFILE='slow';assert.equal(runtime.disclosureActionTimeoutMs(),600000);assert.equal(runtime.reportWorkflowTimeoutMs(),600000);process.env.AI_DISCLOSURE_TIMEOUT_MS='1200000';assert.equal(runtime.disclosureActionTimeoutMs(),600000);
});
