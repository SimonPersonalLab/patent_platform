require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ChatOpenAI } = require("@langchain/openai");
const {
  groupSearchKeywords,
} = require("../../src/modules/patent-search/server/search-strategy/keyword-grouping.ts");

test("专用分组仅发送有限词表，一次短输出保留同义关系与独立部件", async t => {
  const previousMode = process.env.AI_VISION_STRUCTURED_OUTPUT_MODE;
  process.env.AI_VISION_STRUCTURED_OUTPUT_MODE = "json_schema";
  t.after(() => { if (previousMode === undefined) delete process.env.AI_VISION_STRUCTURED_OUTPUT_MODE; else process.env.AI_VISION_STRUCTURED_OUTPUT_MODE = previousMode; });
  const original = ChatOpenAI.prototype.invoke;
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  const signal = AbortSignal.timeout(1000);
  let calls = 0;
  ChatOpenAI.prototype.invoke = async (prompt, options) => {
    calls++;
    assert.equal(options.signal, signal);
    assert.match(prompt, /相关但独立.*不是同义词/);
    assert.doesNotMatch(prompt, /未提供的技术方案|H01M/);
    const schema = options.response_format.json_schema.schema;
    assert.deepEqual(schema.required, ["keywordGroups"]);
    assert.deepEqual(
      schema.properties.keywordGroups.items.properties.keywords.items.enum,
      ["电池模组", "电池模块", "液冷板"],
    );
    return {
      content: JSON.stringify({
        keywordGroups: [
          { keywords: ["电池模组", "电池模块"], operator: "OR" },
          { keywords: ["液冷板"], operator: "AND" },
        ],
      }),
    };
  };
  try {
    const result = await groupSearchKeywords(
      {
        selectedKeywords: ["电池模组", "电池模块", "液冷板"],
        selectedIpcCodes: ["H01M"],
      },
      signal,
    );
    assert.equal(calls, 1);
    assert.equal(result.keywordGroups[0].operator, "OR");
    assert.equal(result.keywordGroups[1].operator, "AND");
  } finally {
    ChatOpenAI.prototype.invoke = original;
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});

test("分组输出中编造词或额外策略字段不会被接受", async () => {
  const original = ChatOpenAI.prototype.invoke;
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  try {
    for (const response of [
      { keywordGroups: [{ keywords: ["汽车外壳"], operator: "OR" }] },
      {
        keywordGroups: [{ keywords: ["电池"], operator: "AND" }],
        keywords: ["虚构词"],
      },
    ]) {
      ChatOpenAI.prototype.invoke = async () => ({
        content: JSON.stringify(response),
      });
      await assert.rejects(
        groupSearchKeywords(
          { selectedKeywords: ["电池"], selectedIpcCodes: [] },
          AbortSignal.timeout(1000),
        ),
      );
    }
  } finally {
    ChatOpenAI.prototype.invoke = original;
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});
