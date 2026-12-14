const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {AsyncLocalStorage}=require('node:async_hooks');
const supported=['OPENAI','OPENAI_STRUCTURED','OPENAI_MATERIAL','OPENAI_AGENT','OPENAI_PARSER','OPENAI_VISION'];
const safe=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120);
function route(value){let p;try{p=new URL(value,'http://localhost').pathname;}catch{return 'unknown';}if(!p.startsWith('/api/'))return 'page-or-static';return p.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi,'[id]').split('/').map(v=>/^[a-zA-Z][a-zA-Z_-]{0,60}$/.test(v)||['api','[id]',''].includes(v)?v:'[value]').join('/');}
function parseRequest(input,init,env,identity){
 let u;try{u=new URL(input instanceof Request?input.url:String(input));}catch{return null;}
 const method=String(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase();
 let body={};try{if(typeof init?.body==='string')body=JSON.parse(init.body)||{};}catch{}
 const api=/\/chat\/completions\/?$/.test(u.pathname)?'chat/completions':/\/responses\/?$/.test(u.pathname)?'responses':null;
 if(method!=='POST'||(!api&&typeof body.model!=='string'))return null;
 const model=typeof body.model==='string'?safe(body.model):'unknown';
 const matchingModels=[],matchingEndpoints=[],matchingAuth=[];
 const headers=new Headers(init?.headers||(input instanceof Request?input.headers:undefined));
 const auth=headers.get('authorization')||'';
 for(const prefix of supported){const common=['OPENAI_STRUCTURED','OPENAI_MATERIAL','OPENAI_AGENT'].includes(prefix);
  const name=prefix==='OPENAI'?env.OPENAI_CHAT_MODEL:env[prefix+'_MODEL']||(common?env.OPENAI_CHAT_MODEL:undefined);
  const base=prefix==='OPENAI'?env.OPENAI_BASE_URL:prefix==='OPENAI_VISION'?env.OPENAI_VISION_URL:env[prefix+'_BASE_URL']||(common?env.OPENAI_BASE_URL:undefined);
  const key=prefix==='OPENAI'?env.OPENAI_API_KEY:env[prefix+'_API_KEY']||(common?env.OPENAI_API_KEY:undefined);
  if(name&&body.model===name)matchingModels.push(prefix);
  if(key&&auth==='Bearer '+key)matchingAuth.push(prefix);
  if(base)try{const b=new URL(base);if(api&&u.origin===b.origin&&u.pathname===b.pathname.replace(/\/+$/,'')+'/'+api)matchingEndpoints.push(prefix);}catch{}
 }
 const roles=Array.isArray(body.messages)?body.messages.map(m=>['system','developer','user','assistant','tool'].includes(m?.role)?m.role:'other'):[];
 const lengths=Array.isArray(body.messages)?body.messages.map(m=>typeof m?.content==='string'?m.content.length:Array.isArray(m?.content)?m.content.reduce((n,b)=>n+(typeof b?.text==='string'?b.text.length:0),0):0):[];
 const schema=body.response_format?.json_schema?.schema;
 const parameters=['temperature','top_p','max_tokens','max_completion_tokens','stream','stream_options','response_format','tools','tool_choice','thinking','enable_thinking','chat_template_kwargs','parallel_tool_calls','reasoning_effort'].filter(k=>Object.hasOwn(body,k));
 const details={model,endpointId:identity(u.origin+u.pathname),authId:identity(auth),path:u.pathname=== '/v1/chat/completions'?'/v1/chat/completions':u.pathname==='/v1/responses'?'/v1/responses':u.pathname.endsWith('/chat/completions')?'[prefix]/chat/completions':u.pathname.endsWith('/responses')?'[prefix]/responses':'[other-path]',api:api||'other',matchingModels,matchingEndpoints,matchingAuth,
  duplicatedEndpoint:/\/chat\/completions\/chat\/completions\/?$/.test(u.pathname),parameters,
  format:['json_schema','json_object','text'].includes(body.response_format?.type)?body.response_format.type:'none',stream:body.stream===true,tools:Array.isArray(body.tools)?body.tools.length:0,
  toolChoice:['auto','required','none'].includes(body.tool_choice)?body.tool_choice:body.tool_choice?'named':'none',
  thinking:body.thinking?.type==='disabled'?'disabled':body.thinking?.type==='enabled'?'enabled':body.thinking===undefined?'absent':'other',
  enableThinking:typeof body.enable_thinking==='boolean'?body.enable_thinking:'absent',chatTemplateThinking:typeof body.chat_template_kwargs?.enable_thinking==='boolean'?body.chat_template_kwargs.enable_thinking:'absent',
  messageCount:roles.length,roles,textCharacters:lengths.reduce((a,b)=>a+b,0),systemCharacters:lengths.filter((_,i)=>['system','developer'].includes(roles[i])).reduce((a,b)=>a+b,0),
  imageCount:Array.isArray(body.messages)?body.messages.reduce((n,m)=>n+(Array.isArray(m?.content)?m.content.filter(b=>b?.type==='image_url').length:0),0):0,
  schemaBytes:schema?Buffer.byteLength(JSON.stringify(schema)):0,temperature:typeof body.temperature==='number'?body.temperature:null,maxTokens:typeof(body.max_tokens??body.max_completion_tokens)==='number'?(body.max_tokens??body.max_completion_tokens):null};
 return {details,body,url:u.href,headers};
}
function errorKind(text){if(!text)return 'empty';let j;try{j=JSON.parse(text);}catch{}const value=String(j?.error?.code||j?.code||'')+' '+String(j?.error?.message||j?.message||text);
 if(/model.{0,60}(not found|does not exist|not exist|unavailable)|model_not_found/i.test(value))return 'model_not_found';
 if(/not found|no route|unknown (path|route)|cannot post/i.test(value))return 'route_or_resource_not_found';
 if(/unsupported|not supported|unknown parameter|extra inputs|invalid.*parameter/i.test(value))return 'unsupported_or_invalid_parameter';
 if(/context.*(length|limit)|too many tokens|maximum.*tokens/i.test(value))return 'context_limit';
 if(/unauthori|forbidden|api.?key|authentication/i.test(value))return 'authentication';return j?'json_error_unspecified':'other_error';}
async function readError(response){const reader=response.clone().body?.getReader();if(!reader)return {errorKind:'empty',errorBytes:0};let size=0,parts=[],timer;const read=async()=>{while(size<16384){const item=await reader.read();if(item.done)break;parts.push(Buffer.from(item.value).subarray(0,16384-size));size+=parts[parts.length-1].length;}return Buffer.concat(parts).toString('utf8');};
 try{const text=await Promise.race([read(),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);})]);return {errorKind:text===null?'not_read_in_time':errorKind(text),errorBytes:size};}catch{return {errorKind:'unreadable',errorBytes:size};}finally{clearTimeout(timer);void reader.cancel().catch(()=>{});}}
function install(options={}){
 const directory=options.directory;if(!directory)throw Error('Missing diagnostic output directory');fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,'events-'+process.pid+'.jsonl'),env=options.env||process.env,original=globalThis.fetch,salt=crypto.randomBytes(32),context=new AsyncLocalStorage();let sequence=0;
 const identity=value=>crypto.createHmac('sha256',salt).update(value).digest('hex').slice(0,16);
 const emit=(event,fields={})=>{try{fs.appendFileSync(file,JSON.stringify({time:new Date().toISOString(),pid:process.pid,event,...fields})+'\n');}catch{}};
 const originalEmit=http.Server.prototype.emit;
 http.Server.prototype.emit=function(event,...args){if(event==='request'){const label={requestId:identity(String(++sequence)),route:route(args[0]?.url)};return context.run(label,()=>originalEmit.call(this,event,...args));}return originalEmit.call(this,event,...args);};
 let probes=0;const probed=new Set();
 async function probe(parsed,id,operation){if(!options.probe||probes>=3||probed.has(parsed.details.endpointId+parsed.details.model+parsed.details.authId))return;
  probed.add(parsed.details.endpointId+parsed.details.model+parsed.details.authId);probes++;
  emit('probe.start',{id,parentId:id,operation,purpose:'fixed-text-minimal-chat'});
  try{const headers=new Headers(parsed.headers);headers.delete('content-length');headers.delete('transfer-encoding');const response=await original(parsed.url,{method:'POST',headers,body:JSON.stringify({model:parsed.body.model,messages:[{role:'user',content:'只回复OK'}],stream:false,max_tokens:16}),signal:AbortSignal.timeout(20000)});const meta=response.ok?{}:await readError(response);emit('probe.result',{parentId:id,status:response.status,...meta});try{await response.body?.cancel();}catch{}}
  catch(error){emit('probe.result',{parentId:id,error:['TimeoutError','AbortError'].includes(error?.name)?'timeout':'connection'});}
 }
 async function traced(input,init){let parsed;try{parsed=parseRequest(input,init,env,identity);}catch{}if(!parsed)return original(input,init);
  const id=++sequence,operation=context.getStore()||{route:'background-or-unknown'};const start=Date.now();
  emit('model.request',{id,operation,...parsed.details});
  try{const response=await original(input,init);const meta=response.ok?{}:await readError(response);emit('model.response',{id,status:response.status,elapsedMs:Date.now()-start,...meta});
   console.log(`[模型检查 ${id}] ${operation.route} 模型=${parsed.details.model} 接口=${parsed.details.api} HTTP=${response.status}`);
   if(response.status===404)void probe(parsed,id,operation);return response;
  }catch(error){emit('model.response',{id,error:['AbortError','TimeoutError'].includes(error?.name)?'timeout':'connection',elapsedMs:Date.now()-start});throw error;}
 }
 globalThis.fetch=traced;emit('session.start',{node:process.version,mode:'observe-original-launch',minimalProbes:!!options.probe});
 return {file,close(){if(globalThis.fetch===traced)globalThis.fetch=original;if(http.Server.prototype.emit!==originalEmit)http.Server.prototype.emit=originalEmit;}};
}
module.exports={parseRequest,errorKind,readError,install,route};
if(process.env.PATENT_MODEL_DIAG_DIR&&!globalThis.__patentModelDiagnosticInstalled){globalThis.__patentModelDiagnosticInstalled=true;install({directory:process.env.PATENT_MODEL_DIAG_DIR,probe:process.env.PATENT_MODEL_DIAG_PROBE==='1'});}
