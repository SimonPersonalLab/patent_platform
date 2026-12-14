require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (m, f) =>
  m._compile(
    ts.transpileModule(fs.readFileSync(f, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    f,
  );
const { getQaPatentReadMode } = require("../../src/modules/qa/server/rag/qa-read-policy.ts");
const {
  QaEvidenceSession,
  qaRequiredPatentTopics,
} = require("../../src/modules/qa/server/rag/patent-qa.ts");

test("按用户意图选择概览、详细对比、权利要求或说明书，章节要求优先", () => {
  const cases = [
    ["介绍一下这件专利", "summary"],
    ["电池检测方法有哪些专利", "summary"],
    ["介绍各件的主要创新点", "summary"],
    ["详细了解这件专利", "all"],
    ["比较这三件专利", "all"],
    ["请解释技术方案", "all"],
    ["介绍权利要求", "claims"],
    ["核心权利要求是什么", "claims"],
    ["对比两件专利的权利要求", "claims"],
    ["只看权利要求，不需要说明书", "claims"],
    ["仅介绍说明书", "description"],
    ["介绍权利要求和说明书", "all"],
    ["仅按摘要比较", "summary"],
    ["详细介绍该专利摘要", "summary"],
  ];
  for (const [question, expected] of cases)
    assert.equal(getQaPatentReadMode(question), expected, question);
  assert.equal(
    getQaPatentReadMode("继续获取", [
      { role: "user", content: "对比两件专利的权利要求" },
    ]),
    "claims",
  );
});

test("只问权利要求时只请求该字段，即使模型提出all也不扩大读取", async () => {
  const calls = [];
  const session = new QaEvidenceSession(
    {
      search: async () => ({
        items: [
          {
            id: "a",
            docNumber: "117458012",
            title: "测试专利",
            applicant: "",
            abstract: "摘要",
            kind: "B",
            pubDate: "",
          },
        ],
        limit: 1,
        offset: 0,
        total: 1,
      }),
      materials: async (ids, sections) => {
        calls.push(sections);
        return new Map([
          [
            "a",
            {
              id: "a",
              claims: "真实权利要求",
              description: "不应交给模型的说明书",
              drawings: "",
              availableSections: ["claims", "description"],
            },
          ],
        ]);
      },
      knowledge: async () => {
        throw new Error("不应读取知识库");
      },
    },
    [],
    [],
    () => {},
  );
  session.result.question = "介绍权利要求";
  const found = await session.search({ docNumber: "117458012" });
  assert.deepEqual(calls, [["claims"]]);
  assert.match(found.items[0].material, /真实权利要求/);
  assert.doesNotMatch(found.items[0].material, /不应交给模型/);
  const again = await session.detail(["a"], { section: "all" });
  assert.equal(calls.length, 1);
  assert.ok(
    again.items[0].reading.selected.every((p) => p.section === "claims"),
  );
});

test("宽泛检测方法不能将明确的电池主题变成可选条件", () => {
  for (const question of [
    "电池检测方法有哪些专利",
    "有哪些关于电池测试的专利",
    "是否还有其他的电池检测技术",
  ])
    assert.deepEqual(qaRequiredPatentTopics(question), ["电池"]);
  assert.deepEqual(qaRequiredPatentTopics("有哪些检测方法专利"), []);
});
