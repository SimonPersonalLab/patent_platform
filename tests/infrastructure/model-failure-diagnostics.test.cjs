const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {parseRequest,errorKind,install}=require('../../tools/model-failure-diagnostics/preload.cjs');
const {analyze,writeReport}=require('../../tools/model-failure-diagnostics/analyze.cjs');
const env={OPENAI_CHAT_MODEL:'qwen3.6-27b',OPENAI_BASE_URL:'http://private-model.invalid/v1',OPENAI_API_KEY:'secret-key'};
const request=(extra={})=>({method:'POST',headers:{authorization:'Bearer secret-key'},body:JSON.stringify({model:'qwen3.6-27b',messages:[{role:'system',content:'private-system'},{role:'user',content:'private-material'}],...extra})});
function temporary(){return fs.mkdtempSync(path.join(os.tmpdir(),'model-failure-diag-'));}
function readEvents(folder){return fs.readdirSync(folder).filter(n=>n.endsWith('.jsonl')).flatMap(n=>fs.readFileSync(path.join(folder,n),'utf8').trim().split('\n').map(JSON.parse));}
test('元数据保留配置匹配及参数差异，不保留主机、密钥、材料或自定义路径',()=>{
 const r=parseRequest('http://private-model.invalid/private-route/chat/completions',request({thinking:{type:'disabled'},response_format:{type:'json_object'}}),env,()=> 'anonymous');
 const text=JSON.stringify(r.details);for(const secret of ['private-model','secret-key','private-material','private-system','private-route'])assert.ok(!text.includes(secret));
 assert.equal(r.details.model,'qwen3.6-27b');assert.equal(r.details.thinking,'disabled');assert.equal(r.details.format,'json_object');assert.ok(r.details.matchingModels.includes('OPENAI'));assert.ok(r.details.matchingAuth.includes('OPENAI'));assert.equal(r.details.textCharacters,30);
 assert.equal(parseRequest('http://private-model.invalid/v1/models',{method:'GET'},env,()=>''),null);
});
test('原始业务请求及响应保持原样，空响应404被记录，失败响应正文不落盘',async t=>{
 const folder=temporary();let hook;const input='http://private-model.invalid/v1/chat/completions',init=request();
 const response=new Response('private-response',{status:404});t.mock.method(globalThis,'fetch',async(i,o)=>{assert.equal(i,input);assert.equal(o,init);return response;});
 try{hook=install({directory:folder,env});const returned=await fetch(input,init);assert.equal(returned,response);assert.equal(await returned.text(),'private-response');const events=readEvents(folder);assert.equal(events.find(e=>e.event==='model.response').status,404);const text=JSON.stringify(events);for(const value of ['private-response','private-model','secret-key','private-material'])assert.ok(!text.includes(value));}finally{hook?.close();fs.rmSync(folder,{recursive:true,force:true});}
});
test('404固定最小对照不重发材料，同配置只探测一次，最多三组',async t=>{
 const folder=temporary();let hook,businessCalls=0,probeCalls=0;
 t.mock.method(globalThis,'fetch',async(input,init)=>{const body=JSON.parse(init.body);if(body.messages[0].content==='只回复OK'){probeCalls++;assert.equal(body.max_tokens,16);assert.equal(new Headers(init.headers).get('content-length'),null);assert.ok(!JSON.stringify(body).includes('private-material'));return new Response('{}',{status:200});}businessCalls++;return new Response(null,{status:404});});
 try{hook=install({directory:folder,env,probe:true});for(let i=0;i<5;i++)await fetch('http://private-model.invalid/v'+i+'/chat/completions',request());await fetch('http://private-model.invalid/v0/chat/completions',request());for(let n=0;n<30&&readEvents(folder).filter(e=>e.event==='probe.result').length<3;n++)await new Promise(r=>setTimeout(r,10));assert.equal(businessCalls,6);assert.equal(probeCalls,3);assert.equal(readEvents(folder).filter(e=>e.event==='probe.result'&&e.status===200).length,3);}finally{hook?.close();fs.rmSync(folder,{recursive:true,force:true});}
});
test('空404不伪造唯一原因；同目标正常请求和最小对照成功时列证据及参数差异',()=>{
 const base={pid:1,event:'model.request',model:'qwen3.6-27b',endpointId:'same-endpoint',authId:'same-auth',api:'chat/completions',operation:{route:'/api/agent/disclosures/[id]'},format:'none'};
 const events=[{...base,id:1},{pid:1,id:1,event:'model.response',status:200},{...base,id:2,format:'json_schema',schemaBytes:7000},{pid:1,id:2,event:'model.response',status:404,errorKind:'empty'},{pid:1,parentId:2,event:'probe.result',status:200}];
 const r=analyze(events);assert.equal(r.notFound,1);assert.equal(r.findings[0].baselineId,1);assert.ok(r.findings[0].differences.some(d=>d.field==='format'));assert.match(r.findings[0].reasons.join(''),/尚不能唯一确定/);assert.ok(!r.findings[0].reasons.some(s=>s.includes('已确认：服务响应明确报告模型未找到')));
 const alone=analyze(events.slice(2,4));assert.match(alone.findings[0].reasons.join(''),/证据不足/);
});
test('重复端点与服务明确报错可独立识别，跨进程匿名ID不混比',()=>{
 assert.equal(errorKind(JSON.stringify({error:{code:'model_not_found',message:'Model not found: secret'}})),'model_not_found');
 assert.equal(errorKind(''),'empty');assert.equal(errorKind('{"error":{"message":"unsupported parameter"}}'),'unsupported_or_invalid_parameter');
 const r=analyze([{event:'model.request',pid:1,id:1,endpointId:'same',model:'qwen',authId:'key'},{event:'model.response',pid:1,id:1,status:200},{event:'model.request',pid:2,id:1,endpointId:'same',model:'qwen',authId:'key',duplicatedEndpoint:true},{event:'model.response',pid:2,id:1,status:404}]);assert.equal(r.findings[0].baselineId,undefined);assert.match(r.findings[0].reasons.join(''),/重复/);
});
test('结论文件只使用已捕获证据，半行日志和未发出请求也可处理',()=>{
 const folder=temporary();try{fs.writeFileSync(path.join(folder,'events-123.jsonl'),'{"event":"session.start"}\n{"broken"');const r=writeReport(folder);assert.equal(r.requests,0);assert.match(fs.readFileSync(path.join(folder,'诊断结论.txt'),'utf8'),/没有捕获模型请求/);}finally{fs.rmSync(folder,{recursive:true,force:true});}
});

test('随原Node启动入口预加载，真实HTTP与LangChain调用可关联功能、保留404并生成对照结论',async()=>{
 const folder=temporary(),diagnostic=path.resolve(__dirname,'../../tools/model-failure-diagnostics/preload.cjs');
 const script=path.join(folder,'original-start.cjs'),sdk=require.resolve('@langchain/openai');
 const source=`const http=require('node:http'),assert=require('node:assert/strict');
 const {ChatOpenAI}=require(${JSON.stringify(sdk)});
 function listen(server){return new Promise(r=>server.listen(0,'127.0.0.1',()=>r(server.address().port)));}
 (async()=>{let probes=0;const upstream=http.createServer((req,res)=>{let raw='';req.on('data',b=>raw+=b);req.on('end',()=>{const b=JSON.parse(raw);const failure=b.messages.some(m=>m.content==='failing-private-material');if(failure){res.writeHead(404);res.end();return;}if(b.messages[0].content==='只回复OK')probes++;res.setHeader('content-type','application/json');res.end(JSON.stringify({id:'fixed',object:'chat.completion',created:0,model:'qwen3.6-27b',choices:[{index:0,message:{role:'assistant',content:'OK'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));});});
 const port=await listen(upstream);process.env.OPENAI_BASE_URL='http://127.0.0.1:'+port+'/v1';process.env.OPENAI_CHAT_MODEL='qwen3.6-27b';
 const model=new ChatOpenAI({model:'qwen3.6-27b',apiKey:'test-secret',configuration:{baseURL:process.env.OPENAI_BASE_URL},maxRetries:0});
 const app=http.createServer(async(req,res)=>{try{await model.invoke(req.url.includes('problem')?'failing-private-material':'normal-private-material');res.end('ok');}catch(e){res.statusCode=e.status||500;res.end('failed');}});const local=await listen(app);
 assert.equal((await fetch('http://127.0.0.1:'+local+'/api/patent/parse/numbers',{method:'POST'})).status,200);
 assert.equal((await fetch('http://127.0.0.1:'+local+'/api/disclosure/problem-detection',{method:'POST'})).status,404);
 for(let i=0;i<100&&probes<1;i++)await new Promise(r=>setTimeout(r,20));assert.equal(probes,1);await new Promise(r=>setTimeout(r,50));app.closeAllConnections();upstream.closeAllConnections();await Promise.all([new Promise(r=>app.close(r)),new Promise(r=>upstream.close(r))]);
 })().catch(e=>{console.error(e);process.exit(1)});`;
 try{fs.writeFileSync(script,source);const {spawn}=require('node:child_process');const child=spawn(process.execPath,[script],{env:{...process.env,NODE_OPTIONS:((process.env.NODE_OPTIONS||'')+' --require='+JSON.stringify(diagnostic.replaceAll('\\','/'))).trim(),PATENT_MODEL_DIAG_DIR:folder,PATENT_MODEL_DIAG_PROBE:'1'},windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const timeout=setTimeout(()=>child.kill(),20000);const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});clearTimeout(timeout);assert.equal(code,0,output);const events=readEvents(folder),report=analyze(events);assert.equal(report.successes,1);assert.equal(report.notFound,1);assert.equal(report.findings[0].probe.status,200);assert.equal(report.findings[0].operation.route,'/api/disclosure/problem-detection');assert.ok(report.findings[0].reasons.some(r=>r.includes('相同模型')));const raw=JSON.stringify(events);for(const secret of ['test-secret','failing-private-material','normal-private-material','127.0.0.1'])assert.ok(!raw.includes(secret));}finally{fs.rmSync(folder,{recursive:true,force:true});}
});
