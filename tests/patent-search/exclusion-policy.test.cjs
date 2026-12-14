require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  explicitSearchExclusions,
  enforceSearchExclusions,
} = require("../../src/modules/patent-search/domain/exclusion-policy.ts");
const {
  normalizeSearchStrategyIntent,
  restorePendingSearchIntent,
} = require("../../src/modules/patent-search/server/search-strategy/intent.ts");
const {
  formatKeywordExpression,
} = require("../../src/modules/patent-search/domain/keyword-expression.ts");
const {
  createApprovedSearch,
} = require("../../src/modules/patent-search/server/search-approval.ts");
const original = "新能源汽车的电池热管理技术，但要排除铅酸电池";

test("不同领域按原文提取完整排除对象并重建遗漏排除的检索式", () => {
  for (const [request, keyword, expected] of [
    ["工业水泵，剔除磁力驱动和轴流叶轮，并要求申请日2026年前", "工业水泵", ["磁力驱动", "轴流叶轮"]],
    ["静电除尘装置，不考虑湿式除尘；过滤掉滤袋清灰", "静电除尘装置", ["湿式除尘", "滤袋清灰"]],
    ["工业相机，不用排除滚动快门，不包含红外补光", "工业相机", ["红外补光"]],
    ["非晶硅薄膜，不排除真空蒸镀", "非晶硅薄膜", []],
  ]) {
    const result = enforceSearchExclusions({
      keywords: [keyword], excludedKeywords: [], keywordExpression: keyword,
    }, request);
    assert.deepEqual(result.keywords, [keyword]);
    assert.deepEqual(result.excludedKeywords, expected);
    assert.equal(formatKeywordExpression(result).includes("NOT"), expected.length > 0);
  }
});

test("截图需求保留铅酸电池排除项，只提取完整的风冷散热对象", () => {
  const request = "动力电池散热装置，不是排除铅酸电池，散热不考虑风冷散热";
  const strategy = enforceSearchExclusions({
    keywords: ["动力电池", "散热不考虑风冷散热"],
    excludedKeywords: ["铅酸电池", "散热不考虑风冷散热", "风冷"],
    keywordExpression: "动力电池 AND NOT 铅酸电池",
  }, request);
  assert.deepEqual(strategy.keywords, ["动力电池"]);
  assert.deepEqual(strategy.excludedKeywords, ["铅酸电池", "风冷散热"]);
  assert.equal(strategy.keywordExpression, undefined);
  assert.match(formatKeywordExpression(strategy), /AND NOT \(铅酸电池 OR 风冷散热\)$/);
  const pending = restorePendingSearchIntent({
    toolCallId: "tool",
    originalRequest: request,
    strategy: {
      ...wrong,
      keywords: ["动力电池", "散热不考虑风冷散热"],
      keywordGroups: undefined,
      excludedKeywords: ["铅酸电池", "散热不考虑风冷散热", "风冷"],
    },
  }, null);
  const approved = createApprovedSearch(pending).strategy;
  assert.deepEqual(approved.excludedKeywords, ["铅酸电池", "风冷散热"]);
  assert.match(formatKeywordExpression(approved), /AND NOT \(铅酸电池 OR 风冷散热\)$/);
});
const wrong = {
  topic: "新能源汽车电池热管理",
  keywords: ["新能源汽车", "电池热管理", "锂离子电池", "非铅酸"],
  keywordGroups: [
    { keywords: ["新能源汽车"], operator: "AND" },
    { keywords: ["电池热管理"], operator: "AND" },
    { keywords: ["锂离子电池", "非铅酸"], operator: "OR" },
  ],
  ipcCodes: [],
};

test("从明确排除指令提取完整对象，支持列表和引号且不吞并后续筛选", () => {
  for (const text of [
    original,
    "电池热管理，不包含铅酸电池",
    "排除“铅酸电池”的专利",
  ])
    assert.deepEqual(explicitSearchExclusions(text), ["铅酸电池"]);
  assert.deepEqual(
    explicitSearchExclusions(
      "电池散热，排除铅酸电池和镍镉电池，并要求申请日2026年前",
    ),
    ["铅酸电池", "镍镉电池"],
  );
  for (const text of [
    "非晶硅电池",
    "不要排除铅酸电池",
    "不排除铅酸电池",
    "无需排除铅酸电池",
    "排除2026年以后的专利",
    "排除实用新型",
    "不要检索申请人甲公司",
    "基于排除法识别电池故障的专利",
    "通过排除干扰提高电池检测精度的专利",
    "不要扩展关键词",
  ])
    assert.deepEqual(explicitSearchExclusions(text), []);
});

test("截图里的错误 OR 组必须变成 AND NOT 完整排除词，不保留擅自限定的锂离子电池", () => {
  const result = normalizeSearchStrategyIntent(wrong, original);
  assert.deepEqual(result.keywords, ["新能源汽车", "电池热管理"]);
  assert.deepEqual(result.excludedKeywords, ["铅酸电池"]);
  assert.equal(
    formatKeywordExpression(result),
    "(新能源汽车 AND 电池热管理) AND NOT 铅酸电池",
  );
  assert.deepEqual(normalizeSearchStrategyIntent(result, original), result);
  assert.equal(wrong.keywords.length, 4, "不修改输入对象");
});

test("明确写出的正向技术不会随错误排除组一起删除", () => {
  const result = enforceSearchExclusions(
    wrong,
    "新能源汽车锂离子电池热管理，排除铅酸电池",
  );
  assert(result.keywords.includes("锂离子电池"));
  assert(!result.keywords.includes("非铅酸"));
  assert.deepEqual(result.excludedKeywords, ["铅酸电池"]);
  assert.equal(enforceSearchExclusions(wrong, "新能源汽车的电池热管理"), wrong);
});

test("排除词误入正向词表甚至与排除数组重复时，也能在跨字段校验前纠正", () => {
  const input = {
    ...wrong,
    keywords: ["电池热管理", "铅酸电池"],
    keywordGroups: undefined,
    excludedKeywords: ["铅酸电池", "未指定的锂电池"],
  };
  const result = normalizeSearchStrategyIntent(input, original);
  assert.deepEqual(result.keywords, ["电池热管理"]);
  assert.deepEqual(result.excludedKeywords, ["铅酸电池"]);
});

test("旧待确认记录按完整原文恢复显示和实际确认逻辑，用户手动修改仍优先", () => {
  const pending = { runId: "run", toolCallId: "tool", strategy: wrong };
  const restored = restorePendingSearchIntent(pending, original);
  assert(
    formatKeywordExpression(restored.strategy).endsWith("AND NOT 铅酸电池"),
  );
  assert.deepEqual(createApprovedSearch(restored).strategy.keywords, [
    "新能源汽车",
    "电池热管理",
  ]);
  const edited = { ...restored.strategy, excludedKeywords: [] };
  assert.deepEqual(
    createApprovedSearch(restored, edited).strategy.excludedKeywords,
    [],
  );
  assert.equal(
    restorePendingSearchIntent(pending, "x".repeat(160)),
    pending,
    "不使用截断预览猜测完整排除词",
  );
  const stored = restorePendingSearchIntent(
    { ...pending, originalRequest: original },
    "x".repeat(160),
  );
  assert.deepEqual(stored.strategy.excludedKeywords, ["铅酸电池"]);
  assert.equal(
    restorePendingSearchIntent(pending, null),
    pending,
    "不从模型 topic 推断用户意图",
  );
});
