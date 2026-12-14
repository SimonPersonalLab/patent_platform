require("../helpers/register.cjs");
const {test}=require("node:test");const assert=require("node:assert/strict");const Module=require("node:module");
test("问题检测服务按真实模板请求结构化结果，普通和流式入口均先验证引用",async()=>{
 const filename=require.resolve("../../src/modules/disclosure/server/services/problem-detection/service.ts");delete require.cache[filename];
 const original=Module._load;const queue=[];const prompts=[];
 Module._load=function(name,...args){
  if(name==="@langchain/openai")return {ChatOpenAI:class{}};
  if(name==="@langfuse/langchain")return {CallbackHandler:class{}};
  if(name==="@langchain/core/runnables")return {RunnableSequence:{from:([prompt])=>({invoke:async input=>{prompts.push(await prompt.formatMessages(input));return queue.shift();}})}};
  return original.call(this,name,...args);
 };
 let service;try{service=require(filename);}finally{Module._load=original;}
 const text="控制器根据预设阈值启动冷却水泵。";
 const issue={quote:text,problem:"该阈值对应的温度测量位置没有明确说明。",suggestion:"请核实并补充温度信号的测量位置及阈值确定依据。"};
 queue.push({issues:[issue]});
 assert.match(await service.detectDisclosureProblems({technicalSolution:text}),/描述不清：.*如何修改：.*相关原文：/);
 assert.match(prompts[0][0].content,/quote/);
 queue.push({issues:[]});
 const chunks=[];for await(const chunk of await service.streamProblemDetection({technicalSolution:text}))chunks.push(chunk);
 assert.deepEqual(chunks,[]);
 queue.push({issues:[{...issue,quote:"不在原文中的虚构内容"}]});
 await assert.rejects(service.streamProblemDetection({technicalSolution:text}),/问题检测失败/);
 queue.push({issues:[],figureRequirements:[{type:"flowchart",quote:text},{type:"engineering",quote:"不在原文中的机械装配关系"}]});
 assert.deepEqual((await service.analyzeDisclosureProblems({technicalSolution:text})).figureRequirements,[{type:"flowchart",quote:text}]);
 const background="目前电动汽车普遍存在续航里程短的问题。";
 queue.push({issues:[{
  quote:background,
  problem:"只概括了续航短的现象，未说明受限制的技术环节。",
  suggestion:"请补充实际受影响的部件或工况，并说明续航受限的依据。",
 }]});
 assert.match(await service.detectBackgroundProblems(background),/描述宽泛：.*受限制的技术环节.*相关原文：.*续航里程短/);
 assert.match(prompts.at(-1)[0].content,/不能当作原稿已确认的原因/);
 const pump="脱硫塔浆液循环泵长期高功率运行，导致能耗增加。";
 const outOfScope={
  type:"描述宽泛", quote:pump,
  problem:"该处未给出具体运行参数及耗电量，无法衡量能源浪费。",
  suggestion:"请补充循环浆液泵运行组合、功率和电耗数据。",
 };
 queue.push({issues:[outOfScope]});
 assert.equal(await service.detectBackgroundProblems(pump),"");
 assert.match(prompts.at(-1)[0].content,/定性说明足够清楚即可/);
 assert.match(prompts.at(-1)[0].content,/无实质问题直接返回空数组/);
 queue.push({issues:[]});
 assert.equal(await service.detectBackgroundProblems(pump),"");
 for (const {practice, solution, limitation} of [
  {
   practice:"更换工件规格时，先松开定位板的固定螺栓，手工移动后再重新紧固。",
   solution:"通过导轨移动定位板，并用快锁机构固定位置。",
   limitation:"频繁换型时，每次都要重复松开和紧固，增加换型操作步骤。",
  },
  {
   practice:"任务处理器按请求到达顺序逐条执行，紧急任务和普通任务进入同一个队列。",
   solution:"处理器接收请求后按优先级分队列，先处理紧急队列的数据。",
   limitation:"普通任务积压时，后到的紧急请求需要等待前序任务完成，响应延迟可能增加。",
  },
 ]) {
  queue.push({unexplainedPracticeQuote:practice,issues:[]});
  const findings=await service.detectBackgroundProblems(practice,solution);
  assert.match(findings,/现有做法.*具体局限.*技术表现/);
  assert.ok(findings.includes(practice));
  assert.match(prompts.at(-1)[0].content,/仅列出现有结构、控制方式或操作步骤/);
  assert.ok(prompts.at(-1)[0].content.includes(solution));
  queue.push({unexplainedPracticeQuote:null,issues:[]});
  assert.equal(await service.detectBackgroundProblems(practice+limitation,solution),"");
  queue.push({unexplainedPracticeQuote:solution,issues:[]});
  assert.equal(await service.detectBackgroundProblems(practice,solution),"");
 }
 queue.push({issues:[],figureRequirements:[]});
 assert.deepEqual(await service.analyzeDisclosureProblems({technicalSolution:text}),{text:"",figureRequirements:[]});
 assert.match(prompts.at(-1)[0].content,/参数可由本领域常规选取/);
});
