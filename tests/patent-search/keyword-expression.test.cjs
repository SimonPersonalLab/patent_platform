require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseKeywordExpression,
  formatKeywordExpression,
  compileKeywordExpressionSql,
} = require("../../src/modules/patent-search/domain/keyword-expression.ts");
const {
  lexicalQuery,
} = require("../../src/modules/patent-search/domain/query.ts");
const {
  patentSearchStrategySchema,
} = require("../../src/modules/patent-search/contracts/agent.ts");

test("AI 同义词和排除词统一显示为 AND、OR、NOT，并可无损回读", () => {
  const text = formatKeywordExpression({
    keywords: ["新能源汽车", "电动汽车", "电池热管理"],
    keywordGroups: [
      { keywords: ["新能源汽车", "电动汽车"], operator: "OR" },
      { keywords: ["电池热管理"], operator: "AND" },
    ],
    excludedKeywords: ["铅酸电池", "铅酸蓄电池"],
  });
  assert.equal(
    text,
    "((新能源汽车 OR 电动汽车) AND 电池热管理) AND NOT (铅酸电池 OR 铅酸蓄电池)",
  );
  const parsed = parseKeywordExpression(text);
  assert.deepEqual(parsed.keywords, ["新能源汽车", "电动汽车", "电池热管理"]);
  assert.deepEqual(parsed.excludedKeywords, ["铅酸电池", "铅酸蓄电池"]);
});

test("引号短语及运算符字面量保留原义，IPC 样式文本不被猜成分类号", () => {
  const expression = formatKeywordExpression({
    keywords: ["thermal management", "OR", "H01M10/00"],
  });
  assert.equal(expression, '"thermal management" AND "OR" AND H01M10/00');
  assert.deepEqual(parseKeywordExpression(expression).keywords, [
    "thermal management",
    "OR",
    "H01M10/00",
  ]);
});

test("任意括号层级被保留，不把 OR 分支里的 NOT 错误提升为全局排除", () => {
  const expression = "(电池 AND NOT 铅酸电池) OR 电容";
  const query = lexicalQuery({
    keywordExpression: expression,
    searchScope: "all",
  });
  const alternatives = query.bool.should;
  assert.equal(alternatives[0].bool.must[0].multi_match.query, "电池");
  assert.deepEqual(alternatives[0].bool.must[0].multi_match.fields, [
    "title^4",
    "abstract^2",
    "claims_text^2",
    "description_text",
  ]);
  assert.deepEqual(alternatives[0].bool.must[1].bool.must_not[0].multi_match, {
    query: "铅酸电池",
    fields: ["title", "abstract"],
    type: "phrase",
  });
  assert.equal(alternatives[1].multi_match.query, "电容");
  const values = [];
  const sql = compileKeywordExpressionSql(expression, values);
  assert.deepEqual(values, ["%电池%", "%铅酸电池%", "%电容%"]);
  assert.match(sql, /AND \(NOT \(COALESCE\(p\.title::text, ''\) ILIKE \$2/);
  assert.match(sql, / OR \(COALESCE\(p\.title::text, ''\) ILIKE \$3/);
});

test("非法表达式在服务端也拒绝，不允许静默改写为普通关键词", () => {
  for (const expression of [
    "电池 AND",
    "(电池 OR 电容",
    "电池 NOT 铅酸",
    '电池 AND NOT "铅酸',
    "PA=公司",
    "电*",
    "电池 OR OR 电容",
  ])
    assert.throws(() => parseKeywordExpression(expression));
  const base = { topic: "电池", keywords: ["电池"], ipcCodes: [] };
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...base,
      keywordExpression: "电池 AND NOT 铅酸电池",
    }).success,
    true,
  );
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...base,
      keywordExpression: "电容 AND NOT 铅酸电池",
    }).success,
    false,
  );
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...base,
      keywords: [],
      keywordExpression: "NOT 铅酸电池",
    }).success,
    false,
  );
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...base,
      keywords: [],
      dateTo: "2025-12-31",
      keywordExpression: "NOT 铅酸电池",
    }).success,
    true,
  );
});
