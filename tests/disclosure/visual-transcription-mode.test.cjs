require('../helpers/register.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');const os=require('node:os');const path=require('node:path');
const checkpoint=require('../../src/infrastructure/ai/preparation-checkpoint.ts');
const {recognizeDisclosurePage,extractMultimodalDisclosure}=require('../../src/modules/disclosure/server/services/disclosure-parse/multimodal-parser.ts');
const {createVisionModel,createStructuredModel}=require('../../src/infrastructure/ai/task-model.ts');

function configure(t,values={}) {
  const env={OPENAI_VISION_MODEL:'qwen3.8-flash',OPENAI_VISION_URL:'https://synthetic.aliyuncs.com/v1',OPENAI_VISION_API_KEY:'synthetic',AI_VISION_MODEL_FAMILY:'auto',AI_VISION_STRUCTURED_OUTPUT_MODE:'auto',QWEN_THINKING_MODE:'auto',QWEN_THINKING_PARAMETER:'auto',...values};
  for(const [key,value]of Object.entries(env)){const previous=process.env[key];process.env[key]=value;t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});}
}
function response(data){return new Response(JSON.stringify({id:'synthetic',object:'chat.completion',created:0,model:'qwen3.8-flash',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(data)},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}),{headers:{'content-type':'application/json'}});}
test('千问返回空对象时补做一次并强化字段约束，持续空对象不能作为空白页成功',async t=>{
  configure(t);
  const page={page:3,mime:'image/jpeg',data:Buffer.from('synthetic')};
  const bodies=[];
  let alwaysEmpty=false;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
    const body=JSON.parse(init.body);bodies.push(body);
    return response(alwaysEmpty || bodies.length===1 ? {} : {blocks:[{kind:'text',text:'实际读取的正文'}],unreadable:false,nativeTextUsable:false});
  });
  const result=await recognizeDisclosurePage(page);
  assert.equal(bodies.length,2);
  const system=bodies[1].messages.find(message=>message.role==='system').content;
  assert.match(system,/"required"/);
  assert.match(system,/本次为补做识别/);
  assert.match(system,/不能仅返回/);
  assert.equal(result.blocks[0].text,'实际读取的正文');
  alwaysEmpty=true;
  await assert.rejects(recognizeDisclosurePage(page),error=>error.detail==='invalid_schema' && error.responseCharacters===2);
  assert.equal(bodies.length,4);
});
for(const mode of ['auto','enabled','disabled','omit']) test(`页面转录默认不额外思考，显式用户模式${mode}优先`,async t=>{
  configure(t,{QWEN_THINKING_MODE:mode});let calls=0;
  t.mock.method(globalThis,'fetch',async(_url,init)=>{calls++;const body=JSON.parse(init.body);assert.equal(body.enable_thinking,mode==='omit'?undefined:mode==='enabled');assert.equal(body.max_tokens??body.max_completion_tokens,6000);assert.equal(body.response_format.type,'json_object');return response({blocks:[{kind:'figure',text:'传感器→控制器→阀门'}],unreadable:false,nativeTextUsable:true});});
  const result=await recognizeDisclosurePage({page:3,mime:'image/jpeg',data:Buffer.from('synthetic'),nativeText:'控制器依据温度调节阀门。'.repeat(10)});
  assert.equal(calls,1);assert.equal(result.blocks[0].kind,'figure');assert.equal(result.nativeTextUsable,true);
});

test('内网转录使用模板参数，显式omit不注入参数，其他任务不改变思考默认',async t=>{
  configure(t,{OPENAI_VISION_URL:'http://synthetic.invalid/v1',OPENAI_STRUCTURED_MODEL:'qwen3.8-flash',OPENAI_STRUCTURED_BASE_URL:'http://synthetic.invalid/v1',OPENAI_STRUCTURED_API_KEY:'synthetic'});
  const bodies=[];t.mock.method(globalThis,'fetch',async(_url,init)=>{bodies.push(JSON.parse(init.body));return response({ok:true});});
  await createVisionModel({maxRetries:0,qwenThinkingMode:'disabled'}).invoke('转录测试');
  assert.deepEqual(bodies[0].chat_template_kwargs,{enable_thinking:false});
  await createVisionModel({maxRetries:0}).invoke('图片分析测试');
  await createStructuredModel({maxRetries:0}).invoke('结构化分析测试');
  assert.equal(bodies[1].chat_template_kwargs,undefined);assert.equal(bodies[2].chat_template_kwargs,undefined);
  process.env.QWEN_THINKING_PARAMETER='omit';
  await createVisionModel({maxRetries:0,qwenThinkingMode:'disabled'}).invoke('转录测试');
  assert.equal(bodies[3].chat_template_kwargs,undefined);
});

test('第三页超时仍阻止伪完整结果，重传同一文件复用成功页，仅补失败和未执行页',async t=>{
  configure(t,{DISCLOSURE_VISION_CONCURRENCY:'1'});
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'visual-resume-'));
  const original=checkpoint.preparationCheckpoint;
  checkpoint.preparationCheckpoint=(stage,input,parse,action,options)=>original(stage,input,parse,action,{...options,directory});
  const pages=[1,2,3,4].map(page=>({page,mime:'image/jpeg',data:Buffer.from('page'+page)}));
  const input={fileName:'synthetic.pdf',buffer:Buffer.from('fixture'),cacheScope:'synthetic-owner'};
  const called=[];let fail=true;
  const dependencies={render:async()=>pages,recognize:async page=>{called.push(page.page);if(page.page===3&&fail)throw new Error('request timeout');return {blocks:[{kind:'text',text:'正文'+page.page}],unreadable:false,nativeTextUsable:false};}};
  try{
    await assert.rejects(extractMultimodalDisclosure(input,dependencies),error=>{assert.equal(error.code,'DISCLOSURE_VISUAL_PAGE_FAILED');assert.deepEqual(error.failedPages,[3]);assert.equal(error.completedPages,2);assert.match(error.message,/已保留 2\/4 页成功结果/);return true;});
    fail=false;const result=await extractMultimodalDisclosure(input,dependencies);
    assert.deepEqual(called,[1,2,3,3,4]);assert.equal(result.totalPages,4);assert.deepEqual(result.sourceBlocks.map(b=>b.page),[1,2,3,4]);assert.equal(result.warnings.length,0);
  }finally{checkpoint.preparationCheckpoint=original;await fs.rm(directory,{recursive:true,force:true});}
});
