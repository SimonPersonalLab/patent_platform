require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { createStructuredModel } = require("../../src/infrastructure/ai/task-model.ts");
const adapter = require("../../src/infrastructure/ai/structured-output.ts");
const { prepareFeatureExtractionPlan } = require("../../src/modules/report/server/feature-search-plan.ts");

function configure(t, model, mode) {
  const values = {
    OPENAI_STRUCTURED_MODEL: model, OPENAI_STRUCTURED_BASE_URL: "http://mock.invalid/v1", OPENAI_STRUCTURED_API_KEY: "synthetic-key",
    OPENAI_CHAT_MODEL: "unrelated-text-model", OPENAI_BASE_URL: "http://text.invalid/v1", OPENAI_VISION_MODEL: "unrelated-vision-model",
    AI_TEXT_MODEL_FAMILY: "auto", AI_VISION_MODEL_FAMILY: "auto", AI_VISION_STRUCTURED_OUTPUT_MODE: mode,
    AI_STRUCTURED_OUTPUT_MODE: mode, AI_VISION_TOOL_CALLING_MODE: "auto", AI_TOOL_CALLING_MODE: "auto",
    DEEPSEEK_JSON_THINKING: "auto", QWEN_THINKING_MODE: "omit",
  };
  for (const [key, value] of Object.entries(values)) {
    const previous = process.env[key]; process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}
function completion(model, data) {
  return new Response(JSON.stringify({ id: "test", object: "chat.completion", created: 0, model,
    choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(data) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { headers: { "content-type": "application/json" } });
}
const schema = z.object({ units: z.array(z.object({ text: z.string(),
  references: z.array(z.object({ sourceId: z.string().optional(), quote: z.string().optional(), referenceId: z.string().optional() })),
  uncertainties: z.array(z.string()).default([]),
})), metadata: z.object({ note: z.string().optional() }).optional() });

for (const model of ["deepseek-v4-flash", "qwen3.8-flash"]) {
  for (const mode of ["auto", "json_object", "prompt_json", "json_schema"]) {
    test(`真实SDK：${model}/${mode} 支持嵌套可选引用、缺省字段和本地校验`, async t => {
      configure(t, model, mode);
      let calls = 0, invalid = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        calls++;
        assert.equal(String(url), "http://mock.invalid/v1/chat/completions");
        const body = JSON.parse(init.body);
        assert.equal(body.model, model);
        assert.equal(body.tools, undefined);
        if (mode === "prompt_json") assert.equal(body.response_format, undefined);
        else if (mode === "json_schema") {
          assert.equal(body.response_format.type, "json_schema");
          assert.equal(body.response_format.json_schema.strict, false, "含可选字段的原契约不能强制 strict");
        } else assert.equal(body.response_format.type, "json_object");
        if (model.startsWith("qwen")) assert.equal(body.thinking, undefined);
        return completion(model, invalid ? { units: [{ references: [] }] } : { units: [{ text: "水温采集", references: [{ referenceId: "E1" }] }] });
      });
      const runnable = adapter.compatibleStructuredOutput(createStructuredModel({ maxRetries: 0 }), schema);
      const result = await runnable.invoke("提取技术单元，只返回JSON");
      assert.deepEqual(result, { units: [{ text: "水温采集", references: [{ referenceId: "E1" }], uncertainties: [] }] });
      assert.equal(calls, 1, "协议适配不能增加重试调用");
      invalid = true;
      await assert.rejects(() => runnable.invoke("返回JSON"), error => error.name === "ZodError" || error.name === "StructuredOutputError");
      assert.equal(calls, 2);
    });
  }
  test(`报告识别、分层及质量核验：${model} 省略sourceId后仍能恢复原文`, async t => {
    configure(t, model, "auto");
    const stages = [];
    const text = "通过温度传感器采集水温。";
    t.mock.method(globalThis, "fetch", async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.model, model);
      assert.equal(body.response_format.type, "json_object");
      const prompt = JSON.stringify(body.messages);
      if (prompt.includes("第一阶段：独立技术单元识别")) {
        stages.push("units");
        return completion(model, { units: [{ text: "基于温度传感器的水温采集机制", references: [{ referenceId: "E1" }] }] });
      }
      if (prompt.includes("第二阶段：一级技术特征构建")) {
        stages.push("features");
        return completion(model, { features: [{ text: "基于温度传感器的水温采集", hierarchyLevel: "L1", unitIds: ["U1"] }] });
      }
      stages.push(prompt.includes("独立的技术特征质量核验") ? "review" : "unexpected");
      return completion(model, { updates: [], additions: [], removals: [], addedRelations: [] });
    });
    const plan = await prepareFeatureExtractionPlan({ inventionName: "水温采集", technicalField: "温控", technicalProblem: "", beneficialEffects: "", backgroundTechnology: "",
      technicalSolution: text, protectionPoints: "", sourceBlocks: [{ id: "S1", text, locator: "技术方案" }],
      searchKeywords: [], keyTechnicalFeatures: [], ipcSuggestions: [], sourceTextLength: text.length });
    assert.deepEqual(stages, ["units", "features", "review"]);
    assert.equal(plan.targetStructure.features[0].hierarchyLevel, "L1");
    assert.deepEqual(plan.targetStructure.features[0].citations, [{ sourceId: "S1", quote: text }]);
  });
}

test("Qwen自动JSON适配保留原生工具参数，工具协议不随格式协议降级", async t => {
  configure(t, "qwen3.8-flash", "auto");
  let calls = 0;
  const fetcher = adapter.compatibleModelFetch(async (_url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.tool_choice, "required");
    assert.equal(body.tools[0].function.strict, true);
    return completion(body.model, {});
  }, { model: "qwen3.8-flash", scope: "vision" });
  await fetcher("http://mock.invalid/v1/chat/completions", { body: JSON.stringify({ model: "qwen3.8-flash", messages: [],
    response_format: { type: "json_schema", json_schema: { schema: {} } }, tool_choice: "required", tools: [{ type: "function", function: { name: "lookup", strict: true } }] }) });
  assert.equal(calls, 1);
});
