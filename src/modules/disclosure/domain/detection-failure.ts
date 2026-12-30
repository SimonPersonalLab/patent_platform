/** 展示可操作的错误分类，不把模型正文、网络地址或凭证暴露到界面。 */
export function detectionFailureReason(error:unknown):string {
  let current=error as {name?:string;message?:string;status?:number;statusCode?:number;cause?:unknown;detail?:string;findingIndex?:number;field?:string}|undefined;
  let text='',status=0;
  let validation:typeof current;
  for(let i=0;current&&i<4;i++) {text+=` ${current.name||''} ${current.message||''}`;status=status||Number(current.status||current.statusCode)||0;if(['ProblemDetectionValidationError','ProblemDetectionGroundingError'].includes(current.name||''))validation=current;current=current.cause as typeof current;}
  if(status===401||status===403)return '模型服务认证或权限校验失败';
  if(status===429)return '模型服务限流';
  if(status===504)return '模型服务网关超时（HTTP 504）';
  if(status>=500 && status<600)return `模型服务暂时不可用（HTTP ${status}）`;
  if(status===408||/timeout|timed.?out|超时/i.test(text))return '模型响应超时';
  if(/SolutionFormatError/.test(text))return '模型返回的内容缺失或格式不正确';
  if(status===404)return '模型服务返回HTTP 404，请核对实际接口和模型名称';
  if(status===400||status===422)return '模型请求参数不被服务支持';
  const item=Number.isInteger(validation?.findingIndex)&&validation!.findingIndex!>=0&&validation!.findingIndex!<12?`第${validation!.findingIndex!+1}条问题的`:'';
  if(validation?.name==='ProblemDetectionGroundingError')return `模型返回${item}引用无法在当前原文中定位，请重试检测`;
  if(validation?.name==='ProblemDetectionValidationError'){
    const field=validation.field;
    if(field==='quote')return `模型返回${item}原文引用字段（quote）不符合格式或长度要求`;
    if(field==='problem')return `模型返回${item}问题说明字段（problem）不符合格式或长度要求`;
    if(field==='suggestion')return `模型返回${item}修改建议字段（suggestion）不符合格式或长度要求`;
    return '模型返回的问题列表字段（issues）缺失、类型错误或超过数量限制';
  }
  if(/JSON|Syntax|OutputParser/i.test(text))return '模型返回的内容不是完整有效的JSON';
  if(/Zod|schema|结构|字段/i.test(text))return '模型返回字段缺失或未通过格式校验';
  if(/引文|引用|ground|原文/i.test(text))return '模型返回的引用无法在当前原文中定位';
  if(/network|fetch|connect|ECONN|ENOTFOUND/i.test(text))return '模型服务连接失败';
  return '模型调用或结果核验异常，具体原因请查看服务日志';
}
