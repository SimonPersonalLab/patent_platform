require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ChatOpenAI } = require("@langchain/openai");
const {
  keywordExtractionTimeoutMs,
  preparationTimeoutMs,
  withPreparationBudget,
} = require("../../src/modules/patent-search/server/preparation-budget.ts");
const { extractDisclosureSearchKeywords } = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");

const source = {
  inventionName: "电池冷却装置",
  technicalSolution: "控制器控制冷却泵调节流量。",
  protectionPoints: "冷却泵",
};
const result = { content: JSON.stringify({ keywords: [{ term: "电池冷却装置", source: "inventionName", kind: "OBJECT" }] }) };
const names = ["OPENAI_BASE_URL", "OPENAI_CHAT_MODEL", "OPENAI_API_KEY", "AI_STRUCTURED_OUTPUT_MODE", "SEARCH_KEYWORD_TIMEOUT_MS", "SEARCH_PREPARATION_TIMEOUT_MS"];

async function configured(values, action) {
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { OPENAI_BASE_URL: "http://internal/v1", OPENAI_CHAT_MODEL: "deepseek:671b", OPENAI_API_KEY: "synthetic", AI_STRUCTURED_OUTPUT_MODE: "prompt_json", ...values });
  try { return await action(); }
  finally { for (const name of names) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
}

test("公司DeepSeek普通文本模式使用较长时限，其他模式保留原时限，允许独立配置", async () => {
  await configured({}, () => {
    assert.equal(keywordExtractionTimeoutMs(), 60000);
    assert.equal(preparationTimeoutMs(), 180000);
  });
  await configured({ OPENAI_CHAT_MODEL: "qwen3.6-27b" }, () => {
    assert.equal(keywordExtractionTimeoutMs(), 20000);
    assert.equal(preparationTimeoutMs(), 90000);
  });
  await configured({ AI_STRUCTURED_OUTPUT_MODE: "auto" }, () => {
    assert.equal(keywordExtractionTimeoutMs(), 20000);
    assert.equal(preparationTimeoutMs(), 90000);
  });
  await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "90000", SEARCH_PREPARATION_TIMEOUT_MS: "240000" }, () => {
    assert.equal(keywordExtractionTimeoutMs(), 90000);
    assert.equal(preparationTimeoutMs(), 240000);
  });
  await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "invalid" }, () => assert.throws(keywordExtractionTimeoutMs, /SEARCH_KEYWORD_TIMEOUT_MS/));
});

test("关键词由DeepSeek处理，SDK时限随步骤配置增加并使用文本prompt_json", async () => {
  const original = ChatOpenAI.prototype.invoke;
  let sdkTimeout, format;
  ChatOpenAI.prototype.invoke = async function (_prompt, options) {
    sdkTimeout = this.timeout;
    format = options.response_format;
    return result;
  };
  try {
    await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "90000", SEARCH_PREPARATION_TIMEOUT_MS: "240000" }, async () => {
      assert.deepEqual(await extractDisclosureSearchKeywords(source), ["电池冷却装置"]);
      assert.equal(sdkTimeout, 95000);
      assert.equal(format, undefined);
    });
  } finally { ChatOpenAI.prototype.invoke = original; }
});

test("较慢模型在配置时限内完成时保留真实结果，超时则中止该次请求", async () => {
  const original = ChatOpenAI.prototype.invoke;
  let aborted = false;
  try {
    await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "800", SEARCH_PREPARATION_TIMEOUT_MS: "1500" }, async () => {
      ChatOpenAI.prototype.invoke = async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return result;
      };
      assert.deepEqual(await extractDisclosureSearchKeywords(source), ["电池冷却装置"]);
    });
    await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "100", SEARCH_PREPARATION_TIMEOUT_MS: "1000" }, async () => {
      ChatOpenAI.prototype.invoke = (_prompt, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => { aborted = true; reject(options.signal.reason); }, { once: true });
      });
      await assert.rejects(extractDisclosureSearchKeywords(source), { name: "TimeoutError", deadlineScope: "stage" });
      assert.equal(aborted, true);
    });
  } finally { ChatOpenAI.prototype.invoke = original; }
});

test("前序步骤耗尽整体预算时，关键词按整体期限结束并区分超时来源", async () => {
  const original = ChatOpenAI.prototype.invoke;
  try {
    await configured({ SEARCH_KEYWORD_TIMEOUT_MS: "1000", SEARCH_PREPARATION_TIMEOUT_MS: "150" }, async () => {
      let signal;
      ChatOpenAI.prototype.invoke = (_prompt, options) => {
        signal = options.signal;
        return new Promise(() => {});
      };
      await assert.rejects(withPreparationBudget(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return extractDisclosureSearchKeywords(source);
      }), { name: "TimeoutError", deadlineScope: "overall" });
      assert.equal(signal.aborted, true);
      assert.equal(signal.reason.deadlineScope, "overall");
    });
  } finally { ChatOpenAI.prototype.invoke = original; }
});
