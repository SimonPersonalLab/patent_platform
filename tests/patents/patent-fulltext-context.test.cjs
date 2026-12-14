require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ChatOpenAI } = require("@langchain/openai");
const { parsePatentContent, patentParseRequestSchema } = require("../../src/modules/patents/server/services/parse/service.ts");
const { isContextWindowError, splitPatentText } = require("../../src/modules/patents/server/services/parse/context-window.ts");
const input = text => ({ bibliographicData: "", title: "测试专利", abstract: "", claims: "", description: text, drawings: "" });
const parsed = { inventionName: "测试专利", applicationType: "发明", technicalField: "测试领域", technicalProblem: "技术问题", technicalSolution: "结构、材料选择和操作条件", technicalEffect: "技术效果", technicalOverview: "测试概述" };
const response = () => ({ content: JSON.stringify(parsed), response_metadata: { finish_reason: "stop" } });
const overflow = () => Object.assign(new Error("maximum context length exceeded"), { status: 400, code: "context_length_exceeded" });
async function withModel(invoke, run) {
 const previous = ChatOpenAI.prototype.invoke;
 ChatOpenAI.prototype.invoke = invoke;
 try { return await run(); } finally { ChatOpenAI.prototype.invoke = previous; }
}
const humanText = messages => JSON.stringify(messages.filter(m => m._getType() === "human").map(m => m.content));
test("首次传入完整正文，包括旧阈值后的结尾，不再因12万字字段限制提前拒绝", async () => {
 const text = "正文".repeat(70000) + "结尾必要条件：温度超过35℃才启动。";
 let count = 0;
 assert.equal(patentParseRequestSchema.safeParse(input(text)).success, true);
 await withModel(async messages => { count++; assert.ok(humanText(messages).includes(text)); return response(); }, async () => {
  const result = await parsePatentContent(input(text));
  assert.equal(count, 1); assert.equal(result.meta.processingMode, "full");
  assert.equal(result.meta.inputTextLength, result.meta.analyzedTextLength); assert.equal(result.meta.truncated, false);
 });
});
test("仅上下文超限触发分批，所有正文完成后才归并，并报告批次数", async () => {
 const text = "前段原文".repeat(600) + "\n" + "后段原文".repeat(600) + "结尾参数";
 const calls = []; const successful = [];
 await withModel(async messages => {
  const human = humanText(messages); calls.push(human);
  if (human.includes("<section") && human.length > 4000) throw overflow();
  successful.push(human); return response();
 }, async () => {
  const result = await parsePatentContent(input(text));
  assert.equal(result.meta.processingMode, "batched"); assert.ok(result.meta.batchCount > 1);
  assert.equal(result.meta.analyzedTextLength, result.meta.inputTextLength);
  assert.equal(result.meta.truncated, false); assert.ok(successful.some(s => s.includes("结尾参数")));
  assert.ok(calls[0].includes("前段原文") && calls[0].includes("结尾参数"));
  assert.ok(successful.at(-1).includes('"parts"') || successful.at(-1).includes('\\"parts\\"'));
 });
});
test("限流、认证、超时或其他400错误不被误认为上下文溢出", async () => {
 for (const error of [Object.assign(new Error("rate limit"), { status: 429 }), Object.assign(new Error("invalid request"), { status: 400 }), new Error("timeout"), Object.assign(new Error("unauthorized"), { status: 401 })]) {
  let calls = 0;
  await withModel(async () => { calls++; throw error; }, async () => {
   await assert.rejects(parsePatentContent(input("完整正文".repeat(100))), e => e === error); assert.equal(calls, 1);
  });
 }
 assert.equal(isContextWindowError({ cause: { error: { code: "context_length_exceeded" } } }), true);
 assert.equal(isContextWindowError(new Error("max_tokens exceeds output token limit")), false);
});
test("某批失败则整体报告失败，不能把其他批次冒充完整解析", async () => {
 let calls = 0;
 await withModel(async () => { calls++; if (calls === 1) throw overflow(); throw new Error("batch service failed"); }, async () => {
  await assert.rejects(parsePatentContent(input("正文".repeat(2000))), /batch service failed/); assert.equal(calls, 2);
 });
});
test("二分按字段和段落边界分配，所有字符无损覆盖", () => {
 const original = input("第一段\n第二段\n第三段".repeat(50));
 const [left, right] = splitPatentText(original);
 for (const key of Object.keys(original)) assert.equal(left[key] + right[key], original[key]);
});
