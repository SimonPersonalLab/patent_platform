require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { ChatOpenAI } = require("@langchain/openai");
const { createStructuredModel } = require("../../src/infrastructure/ai/task-model.ts");
const { parseTextOrJsonResponse } = require("../../src/infrastructure/ai/text-or-json-output.ts");
const { decodeCandidateText, decodeReviewText } = require("../../src/modules/disclosure/server/services/section-optimization/text-format.ts");
const { buildDisclosureSectionSuggestion } = require("../../src/modules/disclosure/server/services/section-optimization/service.ts");
const input = { section: "techBackground", userDraft: "水泵以固定转速运行。", technicalSolution: "温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。" };
const candidate = "现有水泵以固定转速运行，电池温度变化时，冷却能力可能难以匹配实际需求。";
const pass = "【复核完成】\nonlyCosmetic: false\nissueCount: 0\nquantityCount: 0\n【/复核完成】";
function stub(t, replies) {
  const requests = [];
  t.mock.method(ChatOpenAI.prototype, "invoke", async function(messages, options) {
    requests.push({ messages, options });
    assert.ok(replies.length, "不应无界重试");
    const value = replies.shift();
    return typeof value === "object" && value.content !== undefined ? value : { content: typeof value === "string" ? value : JSON.stringify(value) };
  });
  return requests;
}
test("全文本生成及复核可以完成，不依赖原生JSON或工具协议", async t => {
  const requests = stub(t, [candidate, pass]);
  const result = await buildDisclosureSectionSuggestion(input);
  assert.equal(result.content, candidate);
  assert.deepEqual(result.optimizationBasis, []);
  assert.equal(requests.length, 2);
  requests.forEach(request => { assert.equal(request.options.response_format, undefined); assert.equal(request.options.tools, undefined); });
});
test("JSON生成及文本复核、文本生成及JSON复核均可混用", async t => {
  stub(t, [{ approved:true, issues:[], paragraphs:[{text:candidate}] }, pass, candidate, {blockingIssues:[],quantityChecks:[],onlyCosmetic:false}]);
  assert.equal((await buildDisclosureSectionSuggestion(input)).content, candidate);
  assert.equal((await buildDisclosureSectionSuggestion(input)).content, candidate);
});
test("普通通过说明不等于复核通过，失败后保留原稿", async t => {
  const requests = stub(t, [candidate, "没有发现问题，可以通过。", "审核通过"]);
  await assert.rejects(buildDisclosureSectionSuggestion(input), /复核未返回可核验/);
  assert.equal(requests.length, 3);
});
test("文本问题结论仍参与事实拦截，不把未通过的候选稿提供给用户", async t => {
  const unsupported = "水泵使用蓝牙远程控制。";
  const review = `【复核完成】
onlyCosmetic: false
issueCount: 1
quantityCount: 0
【问题】
type: unsupportedAddition
sourceQuote: null
suggestionQuote: 蓝牙远程控制
reason: 原稿及核心方案未记载蓝牙远程控制。
【/问题】
【/复核完成】`;
  const requests = stub(t, [unsupported, review, unsupported, review]);
  await assert.rejects(buildDisclosureSectionSuggestion(input), /未通过技术事实复核/);
  assert.equal(requests.length, 4);
});
test("文本候选缺少数值复核时仍拦截，不因格式兼容跳过事实核验", async t => {
  stub(t, ["现有系统温度为30℃。", pass]);
  await assert.rejects(buildDisclosureSectionSuggestion(input), /数值事实未通过核验/);
});
test("文本复核解析问题、改进及数值，并严格检查块数量和布尔值", () => {
  const report = `【复核完成】
onlyCosmetic: false
issueCount: 1
quantityCount: 1
【问题】
type: unsupportedAddition
sourceQuote: null
suggestionQuote: 温度为30℃
reason: 来源没有该温度。
【/问题】
【数值】
candidateId: C1
sourceId: null
status: unsupported
sameObject: false
sameConditions: false
sameMeaning: false
reason: 来源无支持。
【/数值】
【/复核完成】`;
  const parsed = decodeReviewText(report);
  assert.equal(parsed.blockingIssues[0].type, "unsupportedAddition");
  assert.equal(parsed.quantityChecks[0].sameObject, false);
  assert.equal(decodeReviewText(report.replace("issueCount: 1", "issueCount: 0")), undefined);
  assert.equal(decodeReviewText(report.replace("【/数值】", "")), undefined);
  assert.equal(decodeReviewText("未发现问题"), undefined);
  const improvement = pass.replace("【/复核完成】", "【改进】\ntype: completeness\nsourceQuote: 水泵以固定转速运行\nsuggestionQuote: 冷却能力可能难以匹配实际需求\n【/改进】\n【/复核完成】");
  assert.equal(decodeReviewText(improvement).confirmedImprovement.type, "completeness");
  assert.equal(decodeCandidateText("【不通过】与核心方案无关").approved, false);
});
test("非法JSON、空响应、截断、思考块和无效JSON字段不能作为正文", () => {
  const schema = z.object({ approved:z.boolean(), issues:z.array(z.string()), paragraphs:z.array(z.object({text:z.string()})) });
  for (const content of ['{"approved":true,', '```json\n{错误}\n```', '{"text":"正文"}', "", "<think>分析</think>正文", "以下是优化建议：正文"]) {
    assert.throws(() => parseTextOrJsonResponse({content}, schema, decodeCandidateText));
  }
  assert.throws(() => parseTextOrJsonResponse({content:candidate,response_metadata:{finish_reason:"length"}}, schema, decodeCandidateText), /截断/);
  assert.equal(parseTextOrJsonResponse({content:[{type:"text",text:candidate},{type:"reasoning",text:"不应读取"}]}, schema, decodeCandidateText).paragraphs[0].text, candidate);
});
test("真实SDK请求不发送强制JSON参数，兼容不支持response_format的网关", async t => {
  for (const [key,value] of Object.entries({OPENAI_STRUCTURED_MODEL:"deepseek:671b",OPENAI_STRUCTURED_BASE_URL:"http://mock.invalid/v1",OPENAI_STRUCTURED_API_KEY:"synthetic",AI_STRUCTURED_OUTPUT_MODE:"auto",AI_TEXT_MODEL_FAMILY:"auto",DEEPSEEK_JSON_THINKING:"auto"})) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
  const queue = [candidate, pass];
  t.mock.method(globalThis, "fetch", async (_url,init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.response_format,undefined);
    assert.equal(body.tools,undefined);
    return new Response(JSON.stringify({id:"mock",object:"chat.completion",created:0,model:body.model,choices:[{index:0,message:{role:"assistant",content:queue.shift()},finish_reason:"stop"}]}),{headers:{"content-type":"application/json"}});
  });
  assert.ok(createStructuredModel());
  assert.equal((await buildDisclosureSectionSuggestion(input)).content,candidate);
  assert.equal(queue.length,0);
});
