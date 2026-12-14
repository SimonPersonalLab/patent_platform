const fs=require('node:fs'),path=require('node:path');
function analyze(events){const requests=events.filter(e=>e.event==='model.request');const results=new Map(events.filter(e=>e.event==='model.response').map(e=>[e.pid+':'+e.id,e]));const probes=new Map(events.filter(e=>e.event==='probe.result').map(e=>[e.pid+':'+e.parentId,e]));
 const cases=requests.map(r=>({...r,response:results.get(r.pid+':'+r.id),probe:probes.get(r.pid+':'+r.id)}));const good=cases.filter(c=>c.response?.status>=200&&c.response.status<300),bad=cases.filter(c=>c.response?.status===404);const findings=[];
 for(const c of bad){const reasons=[];
  if(c.duplicatedEndpoint)reasons.push('已确认：实际URL含重复的 chat/completions 路径；检查基础地址是否填入了完整接口地址。');
  if(c.response.errorKind==='model_not_found')reasons.push('已确认：服务响应明确报告模型未找到；核对本次实际模型名及该服务发布的名称。');
  if(c.response.errorKind==='unsupported_or_invalid_parameter')reasons.push('已确认：服务响应明确报告参数不支持或无效；需与服务端核对本请求参数列表。');
  const candidates=good.filter(g=>g.pid===c.pid);const exact=candidates.filter(g=>g.endpointId===c.endpointId&&g.model===c.model&&g.authId===c.authId);const baseline=exact.at(-1)||candidates.at(-1);const differences=[];
  if(baseline){for(const key of ['endpointId','model','authId','api','format','stream','tools','toolChoice','thinking','enableThinking','chatTemplateThinking','temperature','maxTokens','schemaBytes','imageCount','messageCount','roles','textCharacters','systemCharacters','parameters'])if(JSON.stringify(c[key])!==JSON.stringify(baseline[key]))differences.push({field:key,normal:baseline[key],failed:c[key]});
   if(exact.length)reasons.push('已确认：同一进程中，相同模型、目标接口及鉴权曾返回2xx；不能把本次404直接归因为模型整体不可用或该端点始终不存在。');
   else if(baseline.endpointId!==c.endpointId||baseline.model!==c.model)reasons.push('已确认：正常与失败调用的目标接口或模型不同；需要核对任务路由和生效配置，差异本身尚不能证明哪项错误。');
  }
  if(c.probe?.status>=200&&c.probe.status<300)reasons.push('已确认：失败后，对同一目标、相同模型及鉴权的固定最小请求返回2xx。应排查业务请求特有参数、内容长度/内容路由，以及服务瞬时状态；尚不能唯一确定某个参数。');
  else if(c.probe?.status===404)reasons.push('对照证据：同目标、同模型的固定最小请求也返回404；应优先核查该路由/模型/网关及服务端日志，而非先改业务JSON格式。');
  if(!reasons.length)reasons.push('证据不足：已捕获实际404，但尚未捕获可比较的2xx调用或服务明确错误类型。请在同一次平台启动中补做正常多篇对比汇总。');
  findings.push({requestId:c.id,pid:c.pid,operation:c.operation,model:c.model,api:c.api,path:c.path,status:404,errorKind:c.response.errorKind,baselineId:baseline?.id,differences,probe:c.probe,reasons,remaining:'如以上证据不能唯一定位原因，请由公司管理员按本记录的时间、模型和接口类型核对网关/推理服务日志。空响应体404不能唯一归因。'});
 }
 return {requests:requests.length,successes:good.length,notFound:bad.length,findings,connectionErrors:cases.filter(c=>c.response?.error).map(c=>({id:c.id,error:c.response.error})),note:'2xx仅代表HTTP层接收，不代表业务输出已通过校验。报告不含真实地址、密钥或材料；不同PID的匿名标识不作跨进程比较。'};
}
function writeReport(directory){const events=[];for(const name of fs.readdirSync(directory).filter(n=>/^events-\d+\.jsonl$/.test(n))){for(const line of fs.readFileSync(path.join(directory,name),'utf8').split('\n'))try{if(line.trim())events.push(JSON.parse(line));}catch{}}
 const report=analyze(events);fs.writeFileSync(path.join(directory,'诊断结果.json'),JSON.stringify(report,null,2));
 const lines=[`模型调用：${report.requests} 次；HTTP成功：${report.successes} 次；404：${report.notFound} 次。`,report.note,''];
 if(!report.requests)lines.push('没有捕获模型请求：确认已使用诊断启动入口，并在本次网址重新执行功能；若仍无记录，客户端可能未经过global fetch，本工具尚不能覆盖。');
 if(!report.notFound)lines.push('本次尚未捕获404，不能认为历史错误已经解决。');
 for(const finding of report.findings){lines.push(`请求 ${finding.requestId}，功能路径 ${finding.operation?.route}，模型 ${finding.model}，接口 ${finding.api}`,...finding.reasons);if(finding.differences.length)lines.push('与正常请求差异：'+finding.differences.map(d=>`${d.field}：${JSON.stringify(d.normal)} → ${JSON.stringify(d.failed)}`).join('；'));lines.push(finding.remaining,'');}
 fs.writeFileSync(path.join(directory,'诊断结论.txt'),'\ufeff'+lines.join('\r\n'));console.log(lines.join('\n'));return report;
}
module.exports={analyze,writeReport};
if(require.main===module){let directory=process.argv[2];if(!directory){const base=path.join(__dirname,'results');const names=fs.existsSync(base)?fs.readdirSync(base).filter(n=>/^run-/.test(n)).sort():[];if(!names.length){console.error('尚无诊断记录，请先运行01启动诊断。');process.exit(1);}directory=path.join(base,names.at(-1));}writeReport(directory);}
