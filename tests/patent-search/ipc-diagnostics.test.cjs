require("../helpers/register.cjs");
const {test}=require("node:test"), assert=require("node:assert/strict"), fs=require("node:fs"), vm=require("node:vm"), ts=require("typescript");
const diagnostics=require("../../src/modules/patent-search/server/ipc/diagnostics.ts");
function load(file,imports,globals={}) {
 const ctx={exports:{},process:{env:{}},AbortSignal,Float32Array,setTimeout,fetch:globalThis.fetch,...globals,require(name){if(name in imports)return imports[name];if(name==="./diagnostics"||name==="../ipc/diagnostics")return diagnostics;return require(name);}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx);
 return ctx.exports;
}
function redisService(env,scan){return load("src/modules/patent-search/server/ipc/ipc-redis.ts",{ioredis:{Redis:class{on(){}disconnect(){}hscan(...args){return scan(...args);}}}},{process:{env}});}
test("Redis配置缺失、认证、连接、超时、权限、类型及无效字典都有明确安全编号",async()=>{
 for(const [env,scan,expected]of[
  [{},()=>[],"IPC_REDIS_NOT_CONFIGURED"],
  [{CLASSIFICATION_STORE:"postgres"},()=>[],"IPC_STORE_INVALID"],
  [{REDIS_URL:"redis://user:secret@private.invalid"},()=>{throw Error("WRONGPASS redis://user:secret@private.invalid");},"IPC_REDIS_AUTH"],
  [{REDIS_URL:"redis://private.invalid"},()=>{throw Object.assign(Error("secret"),{code:"ECONNREFUSED"});},"IPC_REDIS_CONNECTION"],
  [{REDIS_URL:"redis://private.invalid"},()=>{throw Error("Command timed out secret");},"IPC_REDIS_TIMEOUT"],
  [{REDIS_URL:"redis://private.invalid"},()=>{throw Error("NOPERM secret");},"IPC_REDIS_PERMISSION"],
  [{REDIS_URL:"redis://private.invalid"},()=>{throw Error("WRONGTYPE secret");},"IPC_REDIS_TYPE"],
  [{REDIS_URL:"redis://private.invalid"},()=>["0",[]],"IPC_DICTIONARY_EMPTY"],
  [{REDIS_URL:"redis://private.invalid"},()=>["0",["H01M10/613",'{"title_en":"Cooling"}']],"IPC_DICTIONARY_INVALID"],
 ]) await assert.rejects(redisService(env,scan).readIpcCatalog(),error=>{assert.equal(error.diagnosticCode,expected);assert.doesNotMatch(error.message,/secret|private\.invalid/);return true;});
});
const catalog=[{code:"H01M10/613",description:"电池冷却",text:"电池冷却",searchText:"电池冷却"}];
function recommendation(fetch,env={PATENT_EMBEDDING_MODEL:"fixture",PATENT_EMBEDDING_BASE_URL:"http://private.invalid/v1"}){
 return load("src/modules/patent-search/server/ipc/recommendation.ts",{"./model-recommendation":{recommendModelIpc:async()=>[]},"./ipc-redis":{readIpcCatalog:async()=>catalog,ipcVectorStore:()=>undefined},"@/infrastructure/operations/cancellation":{operationSignal:()=>undefined}},{process:{env},fetch});
}
test("向量失败仍保留字典推荐，并区分认证、HTTP、超时、网络及无效格式",async()=>{
 for(const [fetch,expected]of[
  [async()=>Response.json({error:"secret"},{status:401}),"IPC_VECTOR_AUTH"],
  [async()=>Response.json({error:"secret"},{status:503}),"IPC_VECTOR_HTTP"],
  [async()=>{throw Object.assign(Error("secret"),{name:"TimeoutError"});},"IPC_VECTOR_TIMEOUT"],
  [async()=>{throw Error("fetch failed secret private.invalid");},"IPC_VECTOR_CONNECTION"],
  [async()=>Response.json({data:[{index:0,embedding:[0,0]}]}),"IPC_VECTOR_FORMAT"],
  [async()=>new Response("private.invalid secret"),"IPC_VECTOR_FORMAT"],
 ]){const codes=[];const result=await recommendation(fetch).recommendIPC("电池冷却",5,{onDiagnostic:code=>codes.push(code)});assert.equal(result[0].code,"H01M10/613");assert.ok(codes.includes(expected),codes.join(","));assert.doesNotMatch(codes.map(diagnostics.ipcDiagnosticMessage).join(""),/secret|private\.invalid/);}
});
test("未配置向量、字典向量未就绪、无匹配及无主题不会再无提示返回空",async()=>{
 const codes=[];const service=recommendation(async()=>{throw Error("不应调用");},{});
 assert.equal((await service.recommendIPC("电池",5,{onDiagnostic:c=>codes.push(c)})).length,1);
 assert.ok(codes.includes("IPC_VECTOR_NOT_CONFIGURED"));
 await service.recommendIPC("水泥",5,{onDiagnostic:c=>codes.push(c)});assert.ok(codes.includes("IPC_NO_MATCH"));
 await service.recommendIPC("？",5,{onDiagnostic:c=>codes.push(c)});assert.ok(codes.includes("IPC_NO_QUERY_TERMS"));
 const pending=[];const building=recommendation(async(_url,options)=>JSON.parse(options.body).input[0]==="电池冷却主题"?Response.json({data:[{index:0,embedding:[1,0]}]}):new Promise(()=>{}));
 await building.recommendIPC("电池冷却主题",5,{onDiagnostic:c=>pending.push(c)});assert.ok(pending.includes("IPC_VECTOR_BUILDING"));
});
test("IPC工具输出具体诊断并保留有效结果，未知异常不泄露正文",async()=>{
 const contracts=require("../../src/modules/patent-search/contracts/agent.ts");
 let fail=false;
 const tools=load("src/modules/patent-search/server/tools/search-tools.ts",{
  "@mastra/core/tools":{createTool:v=>v},"@/modules/patent-search/server/services/keyword-recommendation/service":{},
  "@/modules/patent-search/server/services/search-formula-generation/service":{recommendIPC:async(_topic,_limit,options)=>{if(fail)throw Error("secret private.invalid");options.onDiagnostic("IPC_VECTOR_AUTH");return[{code:"H01M10/613",description:"电池冷却"}];}},
  "@/modules/patent-search/server/services/patent-search/service":{},"@/modules/patent-search/server/search/client":{},"../../contracts/agent":contracts,"../search-approval":{},
 });
 const result=await tools.recommendIpcTool.execute({topic:"电池"});assert.equal(result.items.length,1);assert.match(result.warning,/IPC_VECTOR_AUTH/);assert.ok(tools.recommendIpcTool.outputSchema.safeParse(result).success);
 fail=true;const failed=await tools.recommendIpcTool.execute({topic:"电池"});assert.equal(failed.items.length,0);assert.match(failed.warning,/IPC_RECOMMENDATION_FAILED/);assert.doesNotMatch(failed.warning,/secret|private\.invalid/);
});
