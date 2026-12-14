const fs=require("node:fs"),path=require("node:path"),net=require("node:net"),{parseEnv}=require("node:util");
const textKeys=["OPENAI_CHAT_MODEL","OPENAI_BASE_URL","OPENAI_API_KEY",...['STRUCTURED','MATERIAL','AGENT'].flatMap(role=>['MODEL','BASE_URL','API_KEY'].map(field=>'OPENAI_'+role+'_'+field))];
function configuration(app,inherited=process.env) {
  const filename=path.join(app,".env");
  if(!fs.existsSync(filename))throw Error("未找到 app/.env，请把整个检查文件夹放到平台根目录下。");
  const file=parseEnv(fs.readFileSync(filename,"utf8"));
  if(!file.OPENAI_CHAT_MODEL||!file.OPENAI_BASE_URL)throw Error("当前 app/.env 缺少 OPENAI_CHAT_MODEL 或 OPENAI_BASE_URL。");
  const env={...inherited};
  for(const [key,value] of Object.entries(file))if(env[key]===undefined)env[key]=value;
  // 仅本次进程采用被检查过的配置，并显式解析专用项的继承关系。
  env.OPENAI_CHAT_MODEL=file.OPENAI_CHAT_MODEL;env.OPENAI_BASE_URL=file.OPENAI_BASE_URL;env.OPENAI_API_KEY=file.OPENAI_API_KEY||'not-required';
  env.AI_STRUCTURED_MODEL_SOURCE=file.AI_STRUCTURED_MODEL_SOURCE||'chat';
  if(!['chat','parser'].includes(env.AI_STRUCTURED_MODEL_SOURCE))throw Error('AI_STRUCTURED_MODEL_SOURCE 必须为 chat 或 parser。');
  for(const role of ['STRUCTURED','MATERIAL','AGENT'])for(const field of ['MODEL','BASE_URL','API_KEY']) {
    const key='OPENAI_'+role+'_'+field,common=field==='MODEL'?'OPENAI_CHAT_MODEL':'OPENAI_'+field;
    const parserKey='OPENAI_PARSER_'+field,visionKey=field==='BASE_URL'?'OPENAI_VISION_URL':'OPENAI_VISION_'+field;
    const inherited=role==='STRUCTURED'&&env.AI_STRUCTURED_MODEL_SOURCE==='parser'?(env[parserKey]||env[visionKey]||(field==='MODEL'?'qwen3.6-27b':field==='API_KEY'?'not-required':undefined)):env[common];
    env[key]=file[key]||inherited;
  }
  // 固定本次解析配置，防止Next随后从隐藏.env文件引入另一套parser，使单篇与结构化再次分离。
  if(env.AI_STRUCTURED_MODEL_SOURCE==='parser')for(const field of ['MODEL','BASE_URL','API_KEY']) {
    const key='OPENAI_PARSER_'+field,visionKey=field==='BASE_URL'?'OPENAI_VISION_URL':'OPENAI_VISION_'+field;
    env[key]=env[key]||env[visionKey]||(field==='MODEL'?'qwen3.6-27b':field==='API_KEY'?'not-required':undefined);
  }
  for(const key of ['AI_STRUCTURED_OUTPUT_MODE','AI_TEXT_MODEL_FAMILY','AI_TOOL_CALLING_MODE','QWEN_THINKING_MODE','QWEN_THINKING_PARAMETER','DEEPSEEK_JSON_THINKING','AI_RUNTIME_PROFILE','AI_TEXT_TIMEOUT_MS','AI_PROBLEM_DETECTION_TIMEOUT_MS','AI_AGENT_TIMEOUT_MS','AI_AGENT_STEP_TIMEOUT_MS','AI_DISCLOSURE_TIMEOUT_MS','REPORT_WORKFLOW_TIMEOUT_MS','REPORT_SECTIONS_TIMEOUT_MS','REPORT_UNITS_TIMEOUT_MS','REPORT_HIERARCHY_TIMEOUT_MS','REPORT_REPAIR_TIMEOUT_MS','REPORT_PREPARATION_TIMEOUT_MS','SEARCH_PREPARATION_TIMEOUT_MS','SEARCH_KEYWORD_TIMEOUT_MS'])if(file[key]!==undefined)env[key]=file[key];
  env.NODE_ENV='production';env.NEXT_TELEMETRY_DISABLED='1';
  env.PORT=file.PORT||inherited.PORT||'3001';env.HOSTNAME=file.HOSTNAME||'127.0.0.1';
  if(!/^\d+$/.test(env.PORT)||Number(env.PORT)<1||Number(env.PORT)>65535)throw Error('PORT 配置无效。');
  return {env,filename,changedKeys:textKeys.filter(key=>inherited[key]!==undefined&&inherited[key]!==env[key]),otherFiles:['.env.production.local','.env.local','.env.production'].filter(name=>fs.existsSync(path.join(app,name)))};
}
function freePort(port){return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',error=>reject(error.code==='EADDRINUSE'?Error(`端口 ${port} 已被占用。请先停止旧平台，再使用本入口启动，避免访问到旧进程。`):error));server.listen(Number(port),'127.0.0.1',()=>server.close(resolve));});}
async function start(root){
  const app=path.resolve(root,'app'),entry=path.join(app,'portable-start.cjs');
  if(!fs.existsSync(entry)||!fs.existsSync(path.join(app,'portable-links.json')))throw Error('未找到 L1 迁移包入口，请将检查文件夹放到 app、runtimes 所在目录下。');
  const cfg=configuration(app);await freePort(cfg.env.PORT);
  for(const [key,value] of Object.entries(cfg.env))process.env[key]=value;
  const display=value=>String(value||'继承通用文字').replace(/[\r\n\x00-\x1f]/g,' ').slice(0,150);
  console.log('本次优先使用当前 app/.env 的文字模型配置，配置文件没有改写。');
  console.log('通用文字模型：'+display(cfg.env.OPENAI_CHAT_MODEL));
  console.log('问题检测及报告模型：'+display(cfg.env.OPENAI_STRUCTURED_MODEL||cfg.env.OPENAI_CHAT_MODEL));
  if(cfg.changedKeys.length)console.log('已在本次进程覆盖同名环境变量：'+cfg.changedKeys.join(', '));
  if(cfg.otherFiles.length)console.log('发现其他环境文件：'+cfg.otherFiles.join(', ')+'；本次文字模型键以 app/.env 为准。');
  console.log('不显示主机、密钥或材料正文；控制台仅显示实际模型请求的路径、模型和参数类型。');
  console.log('请关闭旧页面，打开本次地址：http://127.0.0.1:'+cfg.env.PORT);
  console.log('页面重新执行问题检测或报告准备后，请查看这里的“模型请求/模型响应”。');
  require('./trace.cjs').install(process.env);
  process.chdir(app);require(entry);
}
module.exports={configuration,freePort,start};
if(require.main===module)start(path.resolve(process.argv[2]||path.join(__dirname,'..'))).catch(error=>{console.error(error.message);process.exitCode=1;});
