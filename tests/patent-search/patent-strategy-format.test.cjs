require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  ts = require("typescript");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const {
  validateModelSearchStrategy,
} = require("../../src/modules/patent-search/server/search-strategy/format.ts");
const { patentSearchStrategySchema } = require("../../src/modules/patent-search/contracts/agent.ts");
test("模型分组不得新增词、漏词或重复词", () => {
  const {
    patentModelSearchStrategySchema,
  } = require("../../src/modules/patent-search/contracts/agent.ts");
  for (const keywordGroups of [
    [
      { keywords: ["电池", "蓄电池"], operator: "OR" },
      { keywords: ["容量检测"], operator: "AND" },
    ],
    [{ keywords: ["电池"], operator: "AND" }],
    [...groups, { keywords: ["电池"], operator: "OR" }],
  ])
    assert.equal(
      patentModelSearchStrategySchema.safeParse({ ...strategy, keywordGroups })
        .success,
      false,
    );
});
const groups = [
  { keywords: ["电池"], operator: "AND" },
  { keywords: ["容量检测"], operator: "AND" },
];
const strategy = {
  topic: "电池容量检测",
  keywords: ["电池", "容量检测"],
  ipcCodes: [],
  dateTo: "2025-12-31",
  kind: "I",
  keywordGroups: groups,
};

test("合法输出和可无损解码的数组字符串不增加模型调用", async () => {
  for (const keywordGroups of [groups, JSON.stringify(groups)]) {
    const result = await validateModelSearchStrategy(
      { ...strategy, keywordGroups },
      async () => {
        throw new Error("不得调用修复模型");
      },
    );
    assert.deepEqual(result.keywordGroups, groups);
  }
});
test("修复后必须再次通过校验，并保留原词表、日期和类型", async () => {
  let calls = 0;
  const result = await validateModelSearchStrategy(
    { ...strategy, keywordGroups: "电池 AND 容量检测" },
    async () => {
      calls++;
      return calls === 1
        ? { ...strategy, keywordGroups: [{ keywords: [], operator: "XOR" }] }
        : {
            ...strategy,
            keywords: ["被改写的主题"],
            kind: "U",
            dateTo: "2027-01-01",
            applicant: "擅自添加的申请人",
            excludedKeywords: ["擅自添加的排除词"],
          };
    },
  );
  assert.equal(calls, 2);
  assert.equal(result.dateTo, "2025-12-31");
  assert.equal(result.kind, "I");
  assert.deepEqual(result.keywords, strategy.keywords);
  assert.equal(result.applicant, undefined);
  assert.equal(result.excludedKeywords, undefined);
});

test("格式修复不得更换或丢弃原有排除词，也不得把它们移入正向词表", async () => {
  const result = await validateModelSearchStrategy(
    { ...strategy, excludedKeywords: ["铅酸电池"], keywordGroups: "broken" },
    async () => ({ ...strategy, excludedKeywords: ["锂电池"] }),
  );
  assert.deepEqual(result.excludedKeywords, ["铅酸电池"]);
  assert.deepEqual(result.keywords, strategy.keywords);
});
test("连续失败最多两次，拒绝不合格策略", async () => {
  let calls = 0;
  await assert.rejects(
    validateModelSearchStrategy(
      { ...strategy, keywordGroups: "broken" },
      async () => {
        calls++;
        return { ...strategy, keywordGroups: "still broken" };
      },
    ),
  );
  assert.equal(calls, 2);
});
test("拒绝分组额外字段与非法运算符，不把可空分组误判为数组字符串", () => {
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...strategy,
      keywordGroups: [{ keywords: ["电池"], operator: "OR", execute: "code" }],
    }).success,
    false,
  );
  assert.equal(
    patentSearchStrategySchema.safeParse({
      ...strategy,
      keywordGroups: [{ keywords: ["电池"], operator: "XOR" }],
    }).success,
    false,
  );
  assert.equal(
    patentSearchStrategySchema.parse({ ...strategy, keywordGroups: null })
      .keywordGroups,
    undefined,
  );
});
