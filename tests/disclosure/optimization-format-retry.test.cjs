require('../helpers/register.cjs');
const {test}=require('node:test');const assert=require('node:assert/strict');const {z}=require('zod');
const {compatibleTextOrJsonOutput}=require('../../src/infrastructure/ai/text-or-json-output.ts');
test('生成字段不完整时只补做一次，文本协议恢复后仍校验结果',async()=>{
 const calls=[];const replies=['{}','正文内容'];
 const model={invoke:async(messages)=>{calls.push(messages);return {content:replies.shift()};}};
 const schema=z.object({text:z.string().min(1)});
 const result=await compatibleTextOrJsonOutput(model,schema,'直接返回正文',text=>({text})).invoke([['human','生成章节']]);
 assert.equal(result.text,'正文内容');assert.equal(calls.length,2);
 assert.match(calls[1].at(-1)[1],/不返回JSON/);
});
test('持续无效或截断输出仍拒绝，不能当成正文成功',async()=>{
 const schema=z.object({text:z.string().min(1)});
 for(const truncated of [false,true]){
  let calls=0;const model={invoke:async()=>{calls++;return {content:'{}',response_metadata:{finish_reason:truncated?'length':'stop'}};}};
  await assert.rejects(compatibleTextOrJsonOutput(model,schema,'正文',text=>({text})).invoke('生成'),error=>error.detail===(truncated?'truncated_answer':'invalid_schema'));
  assert.equal(calls,truncated?1:2);
 }
});
test('技术背景优化不再附带独立问题检测',()=>{
 const fs=require('fs');const adapter=fs.readFileSync('src/modules/disclosure/server/service-adapter.ts','utf8');
 assert.doesNotMatch(adapter,/detectBackgroundProblems/);
 const ui=fs.readFileSync('src/modules/disclosure/components/disclosure-guided-workspace.tsx','utf8');
 assert.match(ui,/currentChapter = step === 1 \? "techBackground"/);
 assert.match(ui,/sections\[currentChapter\]\.trim\(\) \? "AI 优化"/);
 assert.doesNotMatch(ui,/技术背景问题检测（提示仅供参考）/);
});
