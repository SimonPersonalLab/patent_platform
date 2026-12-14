const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {describe,install}=require('../../tools/runtime-model-diagnostics/trace.cjs');
const {configuration}=require('../../tools/runtime-model-diagnostics/start.cjs');
test('只记录模型请求元数据，不记录主机、密钥、材料或响应正文',async t=>{
 const env={OPENAI_CHAT_MODEL:'qwen3.6-27b',OPENAI_BASE_URL:'http://private-host.invalid/v1'},logs=[];
 const input='http://private-host.invalid/v1/chat/completions',init={method:'POST',headers:{authorization:'Bearer secret-key'},body:JSON.stringify({model:'qwen3.6-27b',messages:[{role:'user',content:'private-material'}],response_format:{type:'json_object'},stream:false})};
 const originalResponse=new Response('private-response',{status:404});
 t.mock.method(globalThis,'fetch',async(url,opts)=>{assert.equal(url,input);assert.equal(opts,init);return originalResponse;});
 const undo=install(env,line=>logs.push(line));try{const returned=await fetch(input,init);assert.equal(returned,originalResponse);assert.equal(await returned.text(),'private-response');}finally{undo();}
 const text=logs.join('\n');for(const value of ['private-host','secret-key','private-material','private-response'])assert.ok(!text.includes(value));
 assert.match(text,/HTTP 404/);assert.match(text,/模型匹配配置=true 地址匹配配置=true/);
});
test('能区分旧模型、错误基础路径和Responses端点，忽略非模型请求',()=>{
 const env={OPENAI_CHAT_MODEL:'qwen3.6-27b',OPENAI_BASE_URL:'http://model.invalid/v1'};
 const d=describe('http://other.invalid/v1/responses',{method:'POST',body:JSON.stringify({model:'old-model'})},env);
 assert.equal(d.api,'responses');assert.equal(d.modelMatches.length,0);assert.equal(d.endpointMatches.length,0);
 assert.equal(describe('http://model.invalid/v1/models',{method:'GET'},env),null);
 assert.equal(describe('http://model.invalid/v1/chat/completions',{method:'GET'},env),null);
});
test('当前.env文字配置在本次进程优先，其他服务及视觉配置保持原有优先级',async()=>{
 const app=await fs.mkdtemp(path.join(os.tmpdir(),'model-diagnostic-'));
 try{
  await fs.writeFile(path.join(app,'.env'),'OPENAI_CHAT_MODEL=qwen3.6-27b\nOPENAI_BASE_URL=http://model.invalid/v1\nPOSTGRES_HOST=file-db\nOPENAI_VISION_MODEL=file-vision\n');
  await fs.writeFile(path.join(app,'.env.local'),'OPENAI_CHAT_MODEL=old-model\n');
  const inherited={OPENAI_CHAT_MODEL:'old-model',OPENAI_STRUCTURED_MODEL:'old-structured',POSTGRES_HOST:'existing-db',OPENAI_VISION_MODEL:'existing-vision'};
  const cfg=configuration(app,inherited);
  assert.equal(cfg.env.OPENAI_CHAT_MODEL,'qwen3.6-27b');assert.equal(cfg.env.OPENAI_STRUCTURED_MODEL,'qwen3.6-27b');
  assert.equal(cfg.env.OPENAI_BASE_URL,'http://model.invalid/v1');assert.equal(cfg.env.POSTGRES_HOST,'existing-db');assert.equal(cfg.env.OPENAI_VISION_MODEL,'existing-vision');
  assert.equal(inherited.OPENAI_CHAT_MODEL,'old-model');assert.deepEqual(cfg.otherFiles,['.env.local']);
  assert.ok((await fs.readFile(path.join(app,'.env.local'),'utf8')).includes('old-model'));
 }finally{await fs.rm(app,{recursive:true,force:true});}
});

test('Next生产环境加载隐藏环境文件后，仍使用本次选定的文字模型配置',async()=>{
 const app=await fs.mkdtemp(path.join(os.tmpdir(),'next-model-env-'));
 try{
  await fs.writeFile(path.join(app,'.env'),'OPENAI_CHAT_MODEL=qwen3.6-27b\nOPENAI_BASE_URL=http://model.invalid/v1\n');
  await fs.writeFile(path.join(app,'.env.production.local'),'OPENAI_CHAT_MODEL=old-model\nOPENAI_STRUCTURED_MODEL=old-structured\n');
  const source=require.resolve('../../tools/runtime-model-diagnostics/start.cjs');
  const loader=require('node:module').createRequire(require.resolve('next/package.json')).resolve('@next/env');
  const script=`const assert=require('node:assert/strict');const cfg=require(${JSON.stringify(source)}).configuration(${JSON.stringify(app)},{NODE_ENV:'production'});Object.assign(process.env,cfg.env);require(${JSON.stringify(loader)}).loadEnvConfig(${JSON.stringify(app)},false,{info(){},error(){}});assert.equal(process.env.OPENAI_CHAT_MODEL,'qwen3.6-27b');assert.equal(process.env.OPENAI_STRUCTURED_MODEL,'qwen3.6-27b');console.log('production environment aligned');`;
  const {execFileSync}=require('node:child_process');
  assert.match(execFileSync(process.execPath,['-e',script],{encoding:'utf8',windowsHide:true}),/production environment aligned/);
 }finally{await fs.rm(app,{recursive:true,force:true});}
});

test('检查启动入口尊重parser来源，不能把结构化任务重新覆盖成聊天模型',async()=>{
 const app=await fs.mkdtemp(path.join(os.tmpdir(),'model-parser-source-'));
 try{
  await fs.writeFile(path.join(app,'.env'),'OPENAI_CHAT_MODEL=deepseek\nOPENAI_BASE_URL=http://text.invalid/v1\nOPENAI_VISION_MODEL=qwen3.6-27b\nOPENAI_VISION_URL=http://vision.invalid/v1\nOPENAI_VISION_API_KEY=vision-key\nAI_STRUCTURED_MODEL_SOURCE=parser\n');
  const cfg=configuration(app,{OPENAI_STRUCTURED_MODEL:'old-model'});
  assert.equal(cfg.env.OPENAI_STRUCTURED_MODEL,'qwen3.6-27b');assert.equal(cfg.env.OPENAI_STRUCTURED_BASE_URL,'http://vision.invalid/v1');assert.equal(cfg.env.OPENAI_STRUCTURED_API_KEY,'vision-key');assert.equal(cfg.env.OPENAI_AGENT_MODEL,'deepseek');
  assert.equal(cfg.env.OPENAI_PARSER_MODEL,'qwen3.6-27b');assert.equal(cfg.env.OPENAI_PARSER_BASE_URL,cfg.env.OPENAI_STRUCTURED_BASE_URL);assert.equal(cfg.env.OPENAI_PARSER_API_KEY,cfg.env.OPENAI_STRUCTURED_API_KEY);
 }finally{await fs.rm(app,{recursive:true,force:true});}
});
