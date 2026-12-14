require('../helpers/register.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {getTaskModelConfig,normalizeTaskModelConfig,requestModelConfig}=require('../../src/infrastructure/ai/task-model-config.ts');
const {createStructuredModel,createParserModel}=require('../../src/infrastructure/ai/task-model.ts');
const {compatibleStructuredOutput}=require('../../src/infrastructure/ai/structured-output.ts');
const {z}=require('zod');
const base={OPENAI_CHAT_MODEL:'deepseek-test',OPENAI_BASE_URL:'http://text.invalid/v1',OPENAI_API_KEY:'text-key',OPENAI_VISION_MODEL:'qwen3.6-27b',OPENAI_VISION_URL:'http://parser.invalid/gateway/v1',OPENAI_VISION_API_KEY:'vision-key'};
test('默认保持文字模型，parser选项成组复用单篇解析配置及协议，显式覆盖仍优先',()=>{
 assert.deepEqual(getTaskModelConfig('structured',base),{model:'deepseek-test',baseURL:base.OPENAI_BASE_URL,apiKey:'text-key',scope:'text'});
 const env={...base,AI_STRUCTURED_MODEL_SOURCE:'parser'};
 assert.deepEqual(getTaskModelConfig('structured',env),getTaskModelConfig('parser',env));
 assert.equal(getTaskModelConfig('agent',env).model,'deepseek-test');assert.equal(getTaskModelConfig('material',env).model,'deepseek-test');
 assert.equal(getTaskModelConfig('structured',{...env,OPENAI_VISION_URL:undefined}).baseURL,undefined);
 const other={...env,OPENAI_PARSER_MODEL:'private-qwen',OPENAI_PARSER_BASE_URL:'http://dedicated.invalid/v1',OPENAI_PARSER_API_KEY:'parser-key'};
 assert.deepEqual(getTaskModelConfig('structured',other),getTaskModelConfig('parser',other));
 const explicit=getTaskModelConfig('structured',{...other,OPENAI_STRUCTURED_MODEL:'explicit-model',OPENAI_STRUCTURED_BASE_URL:'http://explicit.invalid/v1',OPENAI_STRUCTURED_API_KEY:'explicit-key'});
 assert.equal(explicit.model,'explicit-model');assert.equal(explicit.baseURL,'http://explicit.invalid/v1');assert.equal(explicit.apiKey,'explicit-key');
 assert.throws(()=>getTaskModelConfig('structured',{AI_STRUCTURED_MODEL_SOURCE:'typo'}),/必须为 chat 或 parser/);
});
test('完整聊天接口转换为基础地址，保留网关前缀与普通地址，不更换模型或密钥',()=>{
 assert.deepEqual(normalizeTaskModelConfig({model:' qwen3.6-27b ',baseURL:' http://local.invalid/gateway/v1/chat/completions/ ',apiKey:'key',scope:'text'}),{model:'qwen3.6-27b',baseURL:'http://local.invalid/gateway/v1',apiKey:'key',scope:'text'});
 assert.equal(normalizeTaskModelConfig({baseURL:'http://local.invalid',apiKey:'key',scope:'text'}).baseURL,'http://local.invalid');
 assert.equal(normalizeTaskModelConfig({baseURL:'http://local.invalid/custom/',apiKey:'key',scope:'text'}).baseURL,'http://local.invalid/custom');
});
function configure(t){for(const [key,value] of Object.entries({...base,AI_STRUCTURED_MODEL_SOURCE:'parser',OPENAI_STRUCTURED_MODEL:'',OPENAI_STRUCTURED_BASE_URL:'',OPENAI_STRUCTURED_API_KEY:'',OPENAI_PARSER_MODEL:'',OPENAI_PARSER_BASE_URL:'',OPENAI_PARSER_API_KEY:'',AI_TEXT_MODEL_FAMILY:'deepseek',AI_VISION_MODEL_FAMILY:'qwen',AI_STRUCTURED_OUTPUT_MODE:'prompt_json',AI_VISION_STRUCTURED_OUTPUT_MODE:'json_schema',QWEN_THINKING_MODE:'omit',AI_VISION_TOOL_CALLING_MODE:'native'})){const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});}}
function completion(){return new Response(JSON.stringify({id:'sample',object:'chat.completion',created:0,model:'qwen3.6-27b',choices:[{index:0,message:{role:'assistant',content:'{"ok":true}'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}),{headers:{'content-type':'application/json'}});}
test('真实SDK：结构化与单篇解析使用同一千问地址鉴权，结构化协议跟随解析侧且没有重复路径',async t=>{
 configure(t);process.env.OPENAI_VISION_URL='http://parser.invalid/gateway/v1/chat/completions';
 let calls=0;t.mock.method(globalThis,'fetch',async(input,init)=>{calls++;const url=input instanceof Request?input.url:String(input),body=JSON.parse(init.body);assert.equal(url,'http://parser.invalid/gateway/v1/chat/completions');assert.equal(body.model,'qwen3.6-27b');assert.equal(new Headers(init.headers).get('authorization'),'Bearer vision-key');assert.equal(body.thinking,undefined);return completion();});
 const parser=createParserModel({maxRetries:0}),structured=createStructuredModel({maxRetries:0});assert.deepEqual(requestModelConfig(structured),requestModelConfig(parser));
 await parser.invoke('固定解析样例');
 assert.deepEqual(await compatibleStructuredOutput(structured,z.object({ok:z.boolean()})).invoke('只返回JSON'),{ok:true});assert.equal(calls,2);
});
test('原文字分支也兼容完整聊天地址，404不自动切换模型、不隐式重试',async t=>{
 configure(t);process.env.AI_STRUCTURED_MODEL_SOURCE='chat';process.env.OPENAI_BASE_URL='http://text.invalid/v1/chat/completions';
 let calls=0;t.mock.method(globalThis,'fetch',async(input,init)=>{calls++;assert.equal(String(input),'http://text.invalid/v1/chat/completions');assert.equal(JSON.parse(init.body).model,'deepseek-test');return new Response(null,{status:404});});
 await assert.rejects(createStructuredModel({maxRetries:0}).invoke('固定样例'));assert.equal(calls,1);
});

test('报告特征调用完整继承独立解析别名的协议，不被文字侧DeepSeek设置污染',async t=>{
 configure(t);
 for(const [key,value] of Object.entries({OPENAI_PARSER_MODEL:'company-private-alias',OPENAI_PARSER_BASE_URL:'http://dedicated.invalid/v1',OPENAI_PARSER_API_KEY:'parser-key'})){const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});}
 let calls=0;t.mock.method(globalThis,'fetch',async(input,init)=>{calls++;const body=JSON.parse(init.body);assert.equal(String(input),'http://dedicated.invalid/v1/chat/completions');assert.equal(body.model,'company-private-alias');assert.equal(body.thinking,undefined);assert.equal(body.response_format.type,'json_schema');assert.equal(new Headers(init.headers).get('authorization'),'Bearer parser-key');return completion();});
 const {featureSearchJson}=require('../../src/modules/report/server/feature-search-model.ts');
 assert.deepEqual(await featureSearchJson('固定特征提取验收',z.object({ok:z.boolean()})),{ok:true});assert.equal(calls,1);
});
