require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  hasValidComparisonQuotes,
} = require("../../src/modules/patents/server/services/parse/comparison.ts");
const fs = require("node:fs");
const ts = require("typescript");
const vm = require("node:vm");

const sources = [
  "固定板远离推板的一侧面固定连接有四个复位弹簧。顶针顶出时气膜将透镜与动模型芯表面快速分离。",
  "控制杆上套设有复位弹簧。复位弹簧复位，回复的扭转力使解锁臂和控制杆一起转动。",
];
const point = {
  conclusion: "专利1、专利2均设置弹簧复位机构，但复位对象不同。",
  evidence: [
    { patentIndex: 1, quote: "固定板远离推板的一侧面固定连接有四个复位弹簧" },
    {
      patentIndex: 2,
      quote: "复位弹簧复位，回复的扭转力使解锁臂和控制杆一起转动",
    },
  ],
};
test("共性引用要求至少两篇原文且归属正确，拒绝伪造和拼接依据", () => {
  assert(hasValidComparisonQuotes(point, sources));
  for (const evidence of [
    [point.evidence[0], point.evidence[0]],
    [point.evidence[0], { ...point.evidence[1], patentIndex: 3 }],
    [
      point.evidence[0],
      { ...point.evidence[1], quote: "与顶针配合共同解决光学表面损伤问题" },
    ],
    [
      point.evidence[0],
      { ...point.evidence[1], quote: "控制杆上套设有复位弹簧……控制杆一起转动" },
    ],
  ])
    assert.equal(
      hasValidComparisonQuotes({ ...point, evidence }, sources),
      false,
    );
});

test("候选共性须经原文引用校验和独立复核；被否决的结论不输出", async () => {
  const calls = [];
  const responses = [
    {
      overview: "初稿",
      problems: [{ ...point, conclusion: "都解决外观损伤" }],
      solutions: [point],
      effects: [],
      differences: ["对象不同"],
    },
    {
      overview: "两篇核心技术问题和方案不同，仅局部存在弹簧复位共性。",
      differences: ["专利1为透镜脱模，专利2为把手解锁复位。"],
      decisions: [
        {
          id: "problems-0",
          supported: false,
          reason: "顶针损伤与匀光问题不一致",
        },
        {
          id: "solutions-0",
          supported: true,
          reason: "两篇都记载复位弹簧且结论限定用途不同",
        },
      ],
    },
  ];
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        "src/modules/patents/server/services/parse/service.ts",
        "utf8",
      ),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    {
      exports,
      process,
      console,
      require: (name) => {
        if (name === "./comparison")
          return require("../../src/modules/patents/server/services/parse/comparison.ts");
        if (name === "@/infrastructure/ai/task-model")
          return require("../helpers/task-model-mock.cjs")({
            ChatOpenAI: class {
              async invoke(messages) {
                calls.push(messages);
                return { content: JSON.stringify(responses.shift()) };
              }
            },
          });
        if (name === "@langchain/openai")
          return {
            ChatOpenAI: class {
              async invoke(messages) {
                calls.push(messages);
                return { content: JSON.stringify(responses.shift()) };
              }
            },
          };
        return require(name);
      },
    },
  );
  const analyses = sources.map((source, index) => ({
    fileName: `专利${index + 1}.pdf`,
    result: {
      inventionName: `专利${index + 1}`,
      technicalProblem: "问题",
      technicalSolution: "方案",
      technicalEffect: "效果",
    },
  }));
  const inputs = sources.map((description) => ({
    title: "",
    abstract: "",
    claims: "",
    description,
    drawings: "",
    bibliographicData: "",
  }));
  const focus = "重点对比复位机构的部件和运动方式";
  const result = await exports.summarizePatentAnalyses(analyses, inputs, focus);
  assert.equal(calls.length, 2);
  assert(JSON.stringify(calls[0]).includes(sources[0]));
  assert(JSON.stringify(calls[0]).includes(focus));
  assert(JSON.stringify(calls[1]).includes(focus));
  assert.equal(result.comparisonFocus, focus);
  assert.equal(result.commonTechnicalProblems.length, 0);
  assert.equal(result.commonTechnicalSolutions.length, 1);
  assert.equal(result.commonTechnicalSolutions[0], point.conclusion);
});
