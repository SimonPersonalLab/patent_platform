require("../helpers/register.cjs");
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
const diagnostics=require("../../src/modules/patent-search/server/ipc/diagnostics.ts");
function service(readIpcCatalog,recommendModelIpc){
 const context={exports:{},process:{env:{}},AbortSignal,Float32Array,setTimeout,require(name){
  if(name==="./ipc-redis")return{readIpcCatalog,ipcVectorStore:()=>undefined};
  if(name==="./model-recommendation")return{recommendModelIpc};
  if(name==="./diagnostics")return diagnostics;
  if(name==="@/infrastructure/operations/cancellation")return{operationSignal:()=>undefined};
  return require(name);
 }};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/patent-search/server/ipc/recommendation.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 return context.exports;
}
const catalog=[{code:"H01M10/613",description:"电池冷却",text:"电池冷却",searchText:"电池冷却"},{code:"G01R31/36",description:"电池测试",text:"电池测试",searchText:"电池测试"}];
test("字典有候选时不调用大模型，不为补足数量而重复调用",async()=>{
 const module=service(async()=>catalog,async()=>{throw Error("不应调用模型");});
 const result=await module.recommendIPC("电池冷却",5);
 assert.equal(result[0].code,"H01M10/613");
});
test("字典无词面匹配后只调用一次模型，核实编号并以真实中文释义填充",async()=>{
 let calls=0;const codes=[];
 const module=service(async()=>catalog,async(topic,count)=>{calls++;assert.equal(topic,"蓄能单元故障诊断");assert.equal(count,3);return[{code:"G01R31/36",description:"模型自己写的释义"},{code:"A99Z1/99",description:"虚构编号"}];});
 const result=await module.recommendIPC("蓄能单元故障诊断",3,{onDiagnostic:code=>codes.push(code)});
 assert.equal(calls,1);assert.equal(result.length,1);assert.equal(result[0].description,"电池测试");
 assert.ok(codes.includes("IPC_MODEL_FALLBACK"));assert.ok(!codes.includes("IPC_MODEL_UNVERIFIED"));
});
test("Redis不可用则模型备用，明确未经字典核实并保留原始故障分类",async()=>{
 const codes=[];
 const module=service(async()=>{throw new diagnostics.IpcDiagnosticError("IPC_REDIS_AUTH");},async()=>[{code:"H01M10/613",description:"散热相关"}]);
 const result=await module.recommendIPC("电池冷却",5,{onDiagnostic:c=>codes.push(c)});
 assert.equal(result[0].code,"H01M10/613");assert.match(result[0].description,/未经字典核实/);
 assert.ok(codes.includes("IPC_REDIS_AUTH"));assert.ok(codes.includes("IPC_MODEL_UNVERIFIED"));
});
test("备用模型失败或未知编号不被自动填充，也不泄露响应正文",async()=>{
 for(const reply of [async()=>{throw new diagnostics.IpcDiagnosticError("IPC_MODEL_TIMEOUT");},async()=>[{code:"A99Z1/99",description:"虚构"}],async()=>[]]){
  const codes=[],module=service(async()=>catalog,reply);
  assert.equal((await module.recommendIPC("水泥成型",5,{onDiagnostic:c=>codes.push(c)})).length,0);
  assert.ok(codes.includes("IPC_MODEL_TIMEOUT")||codes.includes("IPC_MODEL_NO_MATCH"));
 }
});
test("纯空输入不调用模型，用户取消后不执行或回填备用推荐",async()=>{
 let calls=0;const controller=new AbortController();
 const module=service(async()=>catalog,async()=>{calls++;controller.abort();return[{code:"H01M10/613",description:"电池"}];});
 assert.equal((await module.recommendIPC("？")).length,0);
 await assert.rejects(module.recommendIPC("水泥",5,{signal:controller.signal}),{name:"AbortError"});
 assert.equal(calls,1);
});
const {ChatOpenAI}=require("@langchain/openai");
const {recommendModelIpc}=require("../../src/modules/patent-search/server/ipc/model-recommendation.ts");
function configure(t){for(const[key,value]of Object.entries({OPENAI_STRUCTURED_MODEL:"deepseek:671b",OPENAI_STRUCTURED_BASE_URL:"http://mock.invalid/v1",OPENAI_STRUCTURED_API_KEY:"synthetic",AI_IPC_MODEL_TIMEOUT_MS:"1000"})){const prior=process.env[key];process.env[key]=value;t.after(()=>prior===undefined?delete process.env[key]:process.env[key]=prior);}}
test("备用模型兼容文本与JSON，无强制response_format，规范去重并限制数量",async t=>{
 configure(t);let content="H01M 10/613 | 电池冷却相关\nH01M10/613 | 重复\nG01R31/36 | 电池测试";
 t.mock.method(ChatOpenAI.prototype,"invoke",async(_messages,options)=>{assert.equal(options.response_format,undefined);return{content};});
 assert.equal((await recommendModelIpc("电池",1)).length,1);
 content=JSON.stringify({items:[{code:"h01m10/613",description:"理由"}]});
 assert.equal((await recommendModelIpc("电池",3))[0].code,"H01M10/613");
 content="无可用推荐";assert.deepEqual(await recommendModelIpc("未知技术",3),[]);
});
test("模型非法JSON、夹带解释、空响应、超时和认证错误均为安全诊断",async t=>{
 configure(t);let response;
 t.mock.method(ChatOpenAI.prototype,"invoke",async()=>{if(response instanceof Error)throw response;return{content:response};});
 for(const content of ['{"items":',"推荐如下：H01M10/613","H99ZZ1/00 | 错误",""]){response=content;await assert.rejects(recommendModelIpc("电池",3),e=>e.diagnosticCode==="IPC_MODEL_FORMAT");}
 response=Object.assign(Error("private-secret"),{status:401});await assert.rejects(recommendModelIpc("电池",3),e=>e.diagnosticCode==="IPC_MODEL_AUTH"&&!e.message.includes("private-secret"));
 response=Object.assign(Error("Request timed out"),{name:"TimeoutError"});await assert.rejects(recommendModelIpc("电池",3),e=>e.diagnosticCode==="IPC_MODEL_TIMEOUT");
});
test("备用模型不响应时按单次时限结束，取消时传递原取消原因",async t=>{
 configure(t);process.env.AI_IPC_MODEL_TIMEOUT_MS="100";
 let activeSignal;
 t.mock.method(ChatOpenAI.prototype,"invoke",async(_messages,options)=>{activeSignal=options.signal;return new Promise(()=>{});});
 await assert.rejects(recommendModelIpc("电池",3),e=>e.diagnosticCode==="IPC_MODEL_TIMEOUT");
 assert.equal(activeSignal.aborted,true);
 const controller=new AbortController();const pending=recommendModelIpc("电池",3,controller.signal);
 controller.abort();await assert.rejects(pending,{name:"AbortError"});
});
