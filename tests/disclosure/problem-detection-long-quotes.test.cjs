require("../helpers/register.cjs");
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {groundedProblemText} = require("../../src/modules/disclosure/domain/grounded-problems.ts");
const quote = "控制器根据温度传感器反馈调节水泵转速，".repeat(25);
const issue = {type:"描述不清",quote,problem:"同一控制条件的先后关系没有明确说明，会影响步骤理解。",suggestion:"请核实并明确对应控制步骤的先后关系及适用工况。"};
test("截图中的长引文不导致整批失败，保留完整且可回查的原文", () => {
  assert.ok(quote.length > 300);
  const result = groundedProblemText({issues:[issue]}, quote);
  assert.ok(result.includes(quote));
});
test("长引文必须完整匹配，不能裁掉虚构尾句后放行", () => {
  assert.throws(() => groundedProblemText({issues:[{...issue,quote:quote+"增加不存在的蓝牙模块。"}]}, quote), /无法定位/);
  assert.throws(() => groundedProblemText({issues:[{...issue,quote:"甲".repeat(4001)}]}, "甲".repeat(4001)));
});
test("单条长引文与其他有效问题一起保留，其他字段的格式错误仍拒绝", () => {
  const short = { ...issue,quote:"控制器根据温度传感器反馈调节水泵转速，",problem:"反馈温度的测量位置未明确说明，可能影响控制条件理解。" };
  assert.equal(groundedProblemText({issues:[short,issue]},quote).split("\n").length,2);
  assert.throws(() => groundedProblemText({issues:[{...issue,problem:"短"}]},quote));
});
test("实际SDK的问题检测默认关闭千问额外思考，上游错误不叠加自动重试", async t => {
  for (const [key,value] of Object.entries({OPENAI_STRUCTURED_MODEL:"qwen3.8-flash",OPENAI_STRUCTURED_BASE_URL:"http://mock.invalid/v1",OPENAI_STRUCTURED_API_KEY:"synthetic",AI_TEXT_MODEL_FAMILY:"auto",QWEN_THINKING_MODE:"auto",QWEN_THINKING_PARAMETER:"auto",AI_RUNTIME_PROFILE:"standard",AI_PROBLEM_DETECTION_TIMEOUT_MS:"150000"})) {
    const previous=process.env[key];process.env[key]=value;
    t.after(()=> previous===undefined ? delete process.env[key] : process.env[key]=previous);
  }
  let calls=0, unavailable=false;
  t.mock.method(globalThis,"fetch",async (_url,init)=> {
    calls++;
    const body=JSON.parse(init.body);
    assert.equal(body.chat_template_kwargs.enable_thinking,false);
    assert.notEqual(body.stream,true);
    if(unavailable)return new Response(JSON.stringify({error:{message:"synthetic unavailable"}}),{status:503,headers:{"content-type":"application/json"}});
    return new Response(JSON.stringify({id:"synthetic",object:"chat.completion",created:0,model:body.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify({issues:[issue],figureRequirements:[]})},finish_reason:"stop"}]}),{headers:{"content-type":"application/json"}});
  });
  const service=require("../../src/modules/disclosure/server/services/problem-detection/service.ts");
  assert.ok((await service.analyzeDisclosureProblems({technicalSolution:quote})).text.includes(quote));
  assert.equal(calls,1);
  unavailable=true;
  await assert.rejects(service.analyzeDisclosureProblems({technicalSolution:quote}),/问题检测失败/);
  assert.equal(calls,2);
});
