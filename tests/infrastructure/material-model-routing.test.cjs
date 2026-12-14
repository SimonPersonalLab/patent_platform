require('../helpers/register.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getTaskModelConfig,assertTaskModelConfigured}=require('../../src/infrastructure/ai/task-model-config.ts');
const {getVisionModelConfig}=require('../../src/infrastructure/ai/vision-model-config.ts');
test('文字提取和业务结构化任务使用DeepSeek，文件解析及图片保持独立',()=>{
 const env={OPENAI_CHAT_MODEL:'deepseek-test',OPENAI_BASE_URL:'https://text.invalid/v1',OPENAI_API_KEY:'text-key',OPENAI_VISION_MODEL:'qwen-test',OPENAI_VISION_URL:'https://vision.invalid/v1',OPENAI_VISION_API_KEY:'vision-key'};
 assert.deepEqual(getTaskModelConfig('material',env),{model:'deepseek-test',baseURL:'https://text.invalid/v1',apiKey:'text-key',scope:'text'});
 assert.equal(getTaskModelConfig('structured',env).model,'deepseek-test');
 assert.equal(getTaskModelConfig('agent',env).model,'deepseek-test');
 assert.equal(getTaskModelConfig('parser',env).model,'qwen-test');
 assert.equal(getVisionModelConfig(env).model,'qwen-test');
 const independent=getTaskModelConfig('material',{...env,OPENAI_MATERIAL_MODEL:'other-text',OPENAI_MATERIAL_BASE_URL:'https://other.invalid/v1',OPENAI_MATERIAL_API_KEY:'other-key'});
 assert.deepEqual(independent,{model:'other-text',baseURL:'https://other.invalid/v1',apiKey:'other-key',scope:'text'});
});
test('文字提取配置缺失时明确报错，不静默回退图片模型',()=>{
 const config=getTaskModelConfig('material',{OPENAI_VISION_MODEL:'qwen-test',OPENAI_VISION_URL:'https://vision.invalid/v1'});
 assert.throws(()=>assertTaskModelConfigured(config),/文字提取模型/);
});
