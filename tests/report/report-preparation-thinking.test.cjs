require('../helpers/register.cjs');
const {test}=require('node:test');const assert=require('node:assert/strict');const {z}=require('zod');
const {featureSearchJson}=require('../../src/modules/report/server/feature-search-model.ts');
const {featureStageTimeoutMs}=require('../../src/modules/patent-search/server/preparation-budget.ts');
function configure(t,mode='auto') {
  const env={OPENAI_STRUCTURED_MODEL:'qwen3.8-flash',OPENAI_STRUCTURED_BASE_URL:'https://synthetic.aliyuncs.com/v1',OPENAI_STRUCTURED_API_KEY:'synthetic',AI_VISION_MODEL_FAMILY:'auto',AI_VISION_STRUCTURED_OUTPUT_MODE:'auto',QWEN_THINKING_MODE:mode,QWEN_THINKING_PARAMETER:'auto',AI_RUNTIME_PROFILE:'standard'};
  for(const [key,value]of Object.entries(env)){const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});}
}
const completion=data=>new Response(JSON.stringify({id:'synthetic',object:'chat.completion',created:0,model:'qwen3.8-flash',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(data)},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}),{headers:{'content-type':'application/json'}});
for(const mode of ['auto','disabled','enabled','omit'])test(`报告准备的识别、分层、修复、提词默认不额外思考，显式${mode}优先`,async t=>{
  configure(t,mode);let calls=0;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{calls++;const body=JSON.parse(init.body);assert.equal(body.enable_thinking,mode==='omit'?undefined:mode==='enabled');assert.equal(body.response_format.type,'json_object');return completion({ok:true});});
  for(const stage of ['units','hierarchy','repair',undefined]) assert.deepEqual(await featureSearchJson('只返回JSON',z.object({ok:z.boolean()}),stage),{ok:true});
  assert.equal(calls,4);assert.equal(featureStageTimeoutMs('units'),90000);assert.equal(featureStageTimeoutMs('hierarchy'),120000);assert.equal(featureStageTimeoutMs('repair'),45000);
});

test('实际栏目关键词与同义分组请求同样使用任务默认，不增加调用轮次',async t=>{
  configure(t);const requests=[];
  t.mock.method(globalThis,'fetch',async(_url,init)=>{const body=JSON.parse(init.body);requests.push(body);assert.equal(body.enable_thinking,false);const prompt=JSON.stringify(body.messages);return completion(prompt.includes('仅对给定词表')?{keywordGroups:[{keywords:['温度传感器'],operator:'AND'},{keywords:['水泵'],operator:'AND'}]}:prompt.includes('IPC/CPC分类号')?{items:[{code:'G05D23/00',description:'温度的控制'}]}:{keywords:[{term:'温度传感器',source:'technicalSolution',kind:'COMPONENT'}]});});
  const {extractDisclosureSearchKeywords}=require('../../src/modules/disclosure/server/services/disclosure-parse/service.ts');
  assert.deepEqual(await extractDisclosureSearchKeywords({inventionName:'水泵控制装置',technicalSolution:'温度传感器连接控制器并调节水泵。',protectionPoints:''}),['温度传感器']);
  const {groupSearchKeywords}=require('../../src/modules/patent-search/server/search-strategy/keyword-grouping.ts');
  assert.equal((await groupSearchKeywords({selectedKeywords:['温度传感器','水泵'],selectedIpcCodes:[]},new AbortController().signal)).keywordGroups.length,2);
  assert.equal(requests.length,2);
});

test("检索主题走报告模型，仅发送技术材料，清理前缀且限制长度", async t => {
  configure(t);
  const { summarizeSearchTopic, resolveSearchTopic } = require("../../src/modules/report/server/feature-search-topic.ts");
  const disclosure = {
    inventionName: "一种用于动力电池模组温度及冷却液流向控制的装置",
    technicalSolution: "根据冷却回路进出口温差调节水泵转速。",
    keyTechnicalFeatures: ["温差控制"],
    sourceBlocks: [{ text: "无关联系信息" }],
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return completion({ topic: "检索主题：‘电池液冷温差调速’。" });
  });
  const summary = await summarizeSearchTopic(disclosure);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].enable_thinking, false);
  assert.match(JSON.stringify(calls[0].messages), /根据冷却回路进出口温差调节水泵转速/);
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /无关联系信息/);
  assert.equal(resolveSearchTopic(summary, disclosure, []), "电池液冷温差调速");
  const failed = await summarizeSearchTopic(disclosure, async () => { throw new Error("timeout"); });
  assert.equal(failed, undefined);
  assert.equal(resolveSearchTopic(failed, disclosure, ["液冷", "温差控制"]), "液冷与温差控制");
  assert.equal(resolveSearchTopic(disclosure.technicalSolution, { ...disclosure, inventionName: "动力电池温控" }, []), "动力电池温控");
  assert.ok([...resolveSearchTopic(undefined, disclosure, [])].length <= 14);
});
