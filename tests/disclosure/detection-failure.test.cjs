require('../helpers/register.cjs');
const {test}=require('node:test');const assert=require('node:assert/strict');
const {detectionFailureReason}=require('../../src/modules/disclosure/domain/detection-failure.ts');
test('检测错误保留原因分类，不暴露敏感错误内容',()=>{
 for(const [cause,expected]of [[new Error('request timeout'),'响应超时'],[new Error('JSON parse failed'),'完整有效的JSON'],[Object.assign(new Error('secret-token'),{status:401}),'认证或权限'],[new Error('ECONNREFUSED private-host'),'连接失败']]){
  const text=detectionFailureReason(new Error('技术方案问题检测失败',{cause}));
  assert.ok(text.includes(expected));assert.doesNotMatch(text,/secret-token|private-host/);
 }
});

test('具体字段错误与引用定位失败分开展示，原文及模型正文不暴露',()=>{
 const {groundedProblemText}=require('../../src/modules/disclosure/domain/grounded-problems.ts');
 const source='控制器连接温度传感器，根据温度控制水泵转速。';
 const valid={quote:source,problem:'温度测量位置未说明，可能影响控制条件的理解。',suggestion:'请核实并说明温度信号的测量位置和适用工况。'};
 const check=(value,expected)=>{let error;try{groundedProblemText(value,source);}catch(e){error=e;}assert.ok(error);const reason=detectionFailureReason(new Error('检测失败',{cause:error}));assert.match(reason,expected);assert.ok(!reason.includes(source));assert.ok(!reason.includes('模型虚构了另一种技术结构'));};
 check({issues:[{...valid,quote:'模型虚构了另一种技术结构。'}]},/第1条.*引用无法/);
 check({issues:[{...valid,problem:'太短'}]},/第1条.*问题说明字段（problem）/);
 check({issues:[{...valid,suggestion:null}]},/第1条.*修改建议字段（suggestion）/);
 check({issues:[{...valid,quote:''}]},/第1条.*原文引用字段（quote）/);
 check({problems:[]},/问题列表字段（issues）/);
 assert.equal(groundedProblemText({issues:[]},source),'');
});

test('404明确保留状态，不能误称为参数格式或原文引用错误',()=>{
 assert.match(detectionFailureReason(Object.assign(new Error('private-host private-model'),{status:404})),/HTTP 404/);
 assert.doesNotMatch(detectionFailureReason(Object.assign(new Error('private-host private-model'),{status:404})),/private-host|private-model|原文引用|参数不被/);
});

test('流程日志记录具体失败条目与字段，仍不记录原文或模型正文',async()=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const {withProcessTrace,recordProcessError}=require('../../src/infrastructure/observability/process-trace.ts');
 const {ProblemDetectionValidationError,ProblemDetectionGroundingError}=require('../../src/modules/disclosure/domain/grounded-problems.ts');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'detection-reason-'));
 try{
  await withProcessTrace('detection-test',async()=>{recordProcessError('disclosure.solution_detection',new ProblemDetectionValidationError('suggestion',1));recordProcessError('disclosure.solution_detection',new ProblemDetectionGroundingError(0));return new Response('private-original-material');},{enabled:true,directory,console:false});
  const files=await fs.readdir(directory),text=await fs.readFile(path.join(directory,files[0]),'utf8');
  const errors=text.trim().split('\n').map(JSON.parse).filter(r=>r.event==='stage.error');
  assert.equal(errors[0].outputField,'suggestion');assert.equal(errors[0].findingIndex,1);assert.equal(errors[0].reason,'invalid_format');assert.equal(errors[1].outputDetail,'unmatched_quote');assert.ok(!text.includes('private-original-material'));
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
