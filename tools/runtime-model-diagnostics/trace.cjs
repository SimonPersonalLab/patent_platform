const fields = ["OPENAI", "OPENAI_STRUCTURED", "OPENAI_MATERIAL", "OPENAI_AGENT", "OPENAI_PARSER", "OPENAI_VISION"];
const safe = value => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g," ").slice(0,150) : "未知";
function describe(input, init, env = process.env) {
  let url; try { url = new URL(input instanceof Request ? input.url : String(input)); } catch { return null; }
  const api = /\/chat\/completions\/?$/.test(url.pathname) ? "chat/completions" : /\/responses\/?$/.test(url.pathname) ? "responses" : null;
  if (!api || String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase() !== "POST") return null;
  let body = {}; if (typeof init?.body === "string") try { body = JSON.parse(init.body) || {}; } catch {}
  const model = typeof body.model === "string" ? body.model : null;
  const matches = [], endpoints = [];
  for (const prefix of fields) {
    const name = prefix === "OPENAI" ? env.OPENAI_CHAT_MODEL : env[prefix+"_MODEL"] || (["OPENAI_STRUCTURED","OPENAI_MATERIAL","OPENAI_AGENT"].includes(prefix) ? env.OPENAI_CHAT_MODEL : undefined);
    const base = prefix === "OPENAI" ? env.OPENAI_BASE_URL : prefix === "OPENAI_VISION" ? env.OPENAI_VISION_URL : env[prefix+"_BASE_URL"] || (["OPENAI_STRUCTURED","OPENAI_MATERIAL","OPENAI_AGENT"].includes(prefix) ? env.OPENAI_BASE_URL : undefined);
    if (model && model === name) matches.push(prefix);
    if (base) try { const configured = new URL(base); if (url.origin === configured.origin && url.pathname === configured.pathname.replace(/\/+$/,"")+"/"+api) endpoints.push(prefix); } catch {}
  }
  return {model:safe(model),modelKnown:model!==null,path:safe(url.pathname),api,modelMatches:matches,endpointMatches:endpoints,
    format: ["json_object","json_schema","text"].includes(body.response_format?.type) ? body.response_format.type : "none",
    stream:body.stream === true,tools:Array.isArray(body.tools)&&body.tools.length>0,
    imageInput:Array.isArray(body.messages)&&body.messages.some(message=>Array.isArray(message?.content)&&message.content.some(part=>part?.type==="image_url")),
    thinking:body.thinking!==undefined,enableThinking:body.enable_thinking!==undefined,chatTemplate:body.chat_template_kwargs!==undefined};
}
function install(env=process.env,write=line=>console.log(line)) {
  const original = globalThis.fetch; let sequence=0;
  async function traced(input,init) {
    const details=describe(input,init,env);if(!details)return original(input,init);
    const id=++sequence;
    write(`[模型请求 ${id}] 模型=${details.model} 路径=${details.path} 协议=${details.api} 模型匹配配置=${details.modelKnown?details.modelMatches.length>0:'无法判断'} 地址匹配配置=${details.endpointMatches.length>0}`);
    write(`[模型参数 ${id}] 格式=${details.format} 流式=${details.stream} 工具=${details.tools} 图片=${details.imageInput} thinking=${details.thinking} enable_thinking=${details.enableThinking} chat_template_kwargs=${details.chatTemplate}`);
    try {const response=await original(input,init);write(`[模型响应 ${id}] HTTP ${response.status}`);return response;}
    catch(error){write(`[模型响应 ${id}] 连接异常：${safe(error?.name)}`);throw error;}
  }
  globalThis.fetch=traced;
  return ()=>{if(globalThis.fetch===traced)globalThis.fetch=original;};
}
module.exports={describe,install};
