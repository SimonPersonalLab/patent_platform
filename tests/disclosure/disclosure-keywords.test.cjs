require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    filename,
  );
};
const {
  getDisclosureKeywordSource,
  isNonEntityKeyword,
  disclosureSearchLimits,
} = require("../../src/modules/patent-search/domain/keyword-policy.ts");
const {
  parsedDisclosureSchema,
  parseDisclosureModelResponse,
  parseDisclosureText,
  extractDisclosureSearchKeywords,
} = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");

const disclosure = {
  inventionName: "一种非均匀气隙永磁同步电机",
  technicalField: "背景领域专用词",
  backgroundTechnology: "背景独有铅酸电池，现有方案使用液压传动",
  technicalProblem: "问题独有振动故障",
  technicalSolution:
    "转子采用烧结钕铁硼与非均匀气隙，采用模型预测控制；采集电流后计算参数并输出结果。",
  protectionPoints: "技术保护点为聚磁式转子和石墨烯导热涂层。",
  beneficialEffects: "效果独有降低铜耗，提高效率和功率密度提升",
  keyTechnicalFeatures: ["采集电流后计算参数并输出结果", "提高效率"],
  searchKeywords: ["永磁同步电机", "非均匀气隙"],
  ipcSuggestions: [{ code: "H02K", name: "电机" }],
  sourceTextLength: 500,
};

test("普通文本数量上限为8词5分类，复杂文本可扩展为12词8分类", () => {
  assert.deepEqual(disclosureSearchLimits(disclosure), {
    keywords: 8,
    ipcCodes: 5,
  });
  assert.deepEqual(
    disclosureSearchLimits({
      ...disclosure,
      technicalSolution: "结构".repeat(1600),
    }),
    { keywords: 12, ipcCodes: 8 },
  );
});

test("允许提取原文中的具体效果与应用词，不从有益效果栏目补词", async () => {
  const source = {
    ...disclosure,
    technicalSolution:
      "新能源汽车的电池模块采用液冷板进行冷却和均温，提供热失控防护。",
  };
  await withModel(
    [
      {
        keywords: [
          {
            term: "新能源汽车",
            source: "technicalSolution",
            kind: "APPLICATION",
          },
          { term: "均温", source: "technicalSolution", kind: "EFFECT" },
          { term: "热失控防护", source: "technicalSolution", kind: "EFFECT" },
          { term: "液冷板", source: "technicalSolution", kind: "COMPONENT" },
        ],
      },
    ],
    async () => {
      assert.deepEqual(await extractDisclosureSearchKeywords(source), [
        "新能源汽车",
        "均温",
        "热失控防护",
        "液冷板",
      ]);
    },
  );
});

async function withModel(responses, action) {
  const { ChatOpenAI } = require("@langchain/openai");
  const originalInvoke = ChatOpenAI.prototype.invoke;
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  const prompts = [];
  const options = [];
  ChatOpenAI.prototype.invoke = async (prompt, requestOptions) => {
    prompts.push(prompt);
    options.push(requestOptions);
    const response = responses[prompts.length - 1];
    assert.ok(response, "不应调用额外模型或自动扩展关联词");
    return { content: JSON.stringify(response) };
  };
  try {
    await action(prompts, options);
  } finally {
    ChatOpenAI.prototype.invoke = originalInvoke;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
}

test("关键词模型请求启用原生严格 Schema，要求原词、来源和实体类型", async () => {
  await withModel(
    [
      {
        keywords: [
          { term: "永磁同步电机", source: "inventionName", kind: "OBJECT" },
        ],
      },
    ],
    async (_prompts, options) => {
      await extractDisclosureSearchKeywords(disclosure);
      const format = options[0].response_format;
      assert.equal(format.type, "json_schema");
      assert.equal(format.json_schema.strict, true);
      const schema = format.json_schema.schema;
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.properties.keywords.items.required, [
        "term",
        "source",
        "kind",
      ]);
      assert.equal(
        schema.properties.keywords.items.additionalProperties,
        false,
      );
    },
  );
});

test("关键词输入只保留标题、核心技术方案、技术保护点三个字段", () => {
  const source = getDisclosureKeywordSource(disclosure);
  assert.deepEqual(Object.keys(source), [
    "inventionName",
    "technicalSolution",
    "protectionPoints",
  ]);
  assert.doesNotMatch(
    JSON.stringify(source),
    /铅酸电池|液压传动|降低铜耗|背景领域专用词|问题独有振动故障/,
  );
});

test("统一策略接口可只解析栏目，将关键词提取留给后续并行步骤", async () => {
  await withModel(
    [{ ...disclosure, searchKeywords: ["不应沿用的模型提词"] }],
    async (prompts) => {
      const parsed = await parseDisclosureText(
        `交底书标题：${disclosure.inventionName}\n技术领域：${disclosure.technicalField}\n背景技术：${disclosure.backgroundTechnology}\n技术问题：${disclosure.technicalProblem}\n核心技术方案：${disclosure.technicalSolution}\n技术保护点：${disclosure.protectionPoints}\n有益效果：${disclosure.beneficialEffects}`,
        { extractKeywords: false },
      );
      assert.deepEqual(parsed.searchKeywords, []);
      assert.equal(prompts.length, 0, "明确模板直接本地取原文");
      assert.equal(parsed.technicalSolution, disclosure.technicalSolution);
    },
  );
});

test("模型返回纯词表或省略标注时，仍按原文核对且不接受编造及效果词", async () => {
  await withModel(
    [
      {
        keywords: [
          "永磁同步电机",
          { term: "烧结钕铁硼" },
          "虚构零件",
          "降低铜耗",
          "采集电流",
        ],
      },
    ],
    async () => {
      assert.deepEqual(await extractDisclosureSearchKeywords(disclosure), [
        "永磁同步电机",
        "烧结钕铁硼",
      ]);
    },
  );
});

test("解析兼容模板栏目别名与缺少技术保护点的历史数据", () => {
  const parsed = parseDisclosureModelResponse(
    JSON.stringify({
      交底书标题: disclosure.inventionName,
      核心技术方案: disclosure.technicalSolution,
      技术保护点: disclosure.protectionPoints,
    }),
    200,
  );
  assert.equal(parsed.inventionName, disclosure.inventionName);
  assert.equal(parsed.technicalSolution, disclosure.technicalSolution);
  assert.equal(parsed.protectionPoints, disclosure.protectionPoints);
  const { protectionPoints, ...legacy } = disclosure;
  assert.doesNotThrow(() => parsedDisclosureSchema.parse(legacy));
  assert.equal(getDisclosureKeywordSource(legacy).protectionPoints, "");
});

test("仅保留来源可回查的技术术语，不接纳背景词、效果类、步骤类和编造词", async () => {
  await withModel(
    [
      {
        keywords: [
          { term: "永磁同步电机", source: "inventionName", kind: "OBJECT" },
          { term: "烧结钕铁硼", source: "technicalSolution", kind: "MATERIAL" },
          {
            term: "模型预测控制",
            source: "technicalSolution",
            kind: "TECHNOLOGY",
          },
          { term: "聚磁式转子", source: "protectionPoints", kind: "STRUCTURE" },
          { term: "聚磁式转子", source: "protectionPoints", kind: "STRUCTURE" },
          { term: "铅酸电池", source: "backgroundTechnology", kind: "OBJECT" },
          { term: "液压传动", source: "technicalSolution", kind: "TECHNOLOGY" },
          { term: "降低铜耗", source: "beneficialEffects", kind: "EFFECT" },
          { term: "采集电流", source: "technicalSolution", kind: "STEP" },
          { term: "纳米晶材料", source: "protectionPoints", kind: "MATERIAL" },
        ],
      },
    ],
    async (prompts) => {
      assert.deepEqual(await extractDisclosureSearchKeywords(disclosure), [
        "永磁同步电机",
        "烧结钕铁硼",
        "聚磁式转子",
      ]);
      assert.doesNotMatch(
        prompts[0],
        /背景独有|效果独有|问题独有|液压传动|铅酸电池/,
      );
      assert.match(prompts[0], /对象、结构、具体效果、部件和应用/);
      assert.match(prompts[0], /动作或过程步骤/);
    },
  );
});

test("抽象算法和模型不能误标成实体保留，真实部件和结构仍可提取", async () => {
  const source = {
    ...disclosure,
    technicalSolution:
      "控制器采用模型预测控制（MPC），建立离散状态空间模型，使用递推最小二乘法（RLS）；结构包括传感器、磁障、磁桥、隔磁槽和非均匀气隙。",
  };
  await withModel(
    [
      {
        keywords: [
          { term: "模型预测控制", source: "technicalSolution", kind: "OBJECT" },
          { term: "MPC", source: "technicalSolution", kind: "COMPONENT" },
          {
            term: "离散状态空间模型",
            source: "technicalSolution",
            kind: "STRUCTURE",
          },
          {
            term: "递推最小二乘法",
            source: "technicalSolution",
            kind: "OBJECT",
          },
          { term: "RLS", source: "technicalSolution", kind: "OBJECT" },
          {
            term: "模型预测控制",
            source: "technicalSolution",
            kind: "TECHNOLOGY",
          },
          ...["控制器", "传感器"].map((term) => ({
            term,
            source: "technicalSolution",
            kind: "COMPONENT",
          })),
          ...["磁障", "磁桥", "隔磁槽", "非均匀气隙"].map((term) => ({
            term,
            source: "technicalSolution",
            kind: "STRUCTURE",
          })),
        ],
      },
    ],
    async (prompts) => {
      assert.deepEqual(await extractDisclosureSearchKeywords(source), [
        "控制器",
        "传感器",
        "磁障",
        "磁桥",
        "隔磁槽",
        "非均匀气隙",
      ]);
      assert.match(
        prompts[0],
        /不提取通用技术名词、算法、数学模型、控制方法或抽象策略/,
      );
      assert.doesNotMatch(prompts[0], /模型预测控制.*可以保留/);
    },
  );
});

test("抽象术语过滤支持中文、英文和缩写，不误删实体材料及结构", () => {
  for (const term of [
    "模型预测控制",
    "模型预测控制（MPC）",
    "MPC",
    "model predictive control",
    "离散状态空间模型",
    "discrete state-space model",
    "递推最小二乘法",
    "RLS",
    "recursive least squares",
    "遗传算法",
    "参数辨识方法",
  ]) {
    assert.equal(isNonEntityKeyword(term), true, term);
  }
  for (const term of [
    "新能源汽车电动机",
    "分数槽集中绕组",
    "非均匀气隙",
    "磁障",
    "磁桥",
    "隔磁槽",
    "纳米晶软磁合金",
    "钕铁硼磁钢",
    "耐电晕复合绝缘材料",
    "控制器",
    "模型预测控制器",
  ]) {
    assert.equal(isNonEntityKeyword(term), false, term);
  }
});

test("模板本地解析后独立提词，不传入背景和效果栏目", async () => {
  await withModel(
    [
      {
        keywords: [
          {
            term: "非均匀气隙",
            source: "technicalSolution",
            kind: "STRUCTURE",
          },
        ],
      },
    ],
    async (prompts) => {
      const result = await parseDisclosureText(
        `交底书标题：${disclosure.inventionName}\n技术领域：${disclosure.technicalField}\n背景技术：${disclosure.backgroundTechnology}\n技术问题：${disclosure.technicalProblem}\n核心技术方案：${disclosure.technicalSolution}\n技术保护点：${disclosure.protectionPoints}\n有益效果：${disclosure.beneficialEffects}`,
      );
      assert.deepEqual(result.searchKeywords, ["非均匀气隙"]);
      assert.equal(
        result.backgroundTechnology,
        disclosure.backgroundTechnology,
      );
      assert.ok(
        result.keyTechnicalFeatures.every((feature) =>
          result.technicalSolution.includes(feature),
        ),
      );
      const keywordInput = JSON.parse(prompts[0].split("允许使用的栏目：")[1]);
      assert.doesNotMatch(
        JSON.stringify(keywordInput),
        /背景独有|效果独有|铅酸电池|降低铜耗/,
      );
      assert.equal(prompts.length, 1);
    },
  );
});

test("不足五个不自动补词，空来源不启动模型", async () => {
  await withModel(
    [
      {
        keywords: [
          { term: "永磁同步电机", source: "inventionName", kind: "OBJECT" },
        ],
      },
    ],
    async (prompts) => {
      assert.deepEqual(await extractDisclosureSearchKeywords(disclosure), [
        "永磁同步电机",
      ]);
      assert.deepEqual(
        await extractDisclosureSearchKeywords({
          inventionName: "",
          technicalSolution: "",
        }),
        [],
      );
      assert.equal(prompts.length, 1);
    },
  );
});

function loadWorkflow(filename, imports) {
  const steps = [];
  const chain = {
    then(step) {
      steps.push(step);
      return this;
    },
    commit() {
      return this;
    },
  };
  const context = {
    exports: {},
    console,
    setTimeout,
    clearTimeout,
    AbortSignal,
    require(name) {
      if (name === "@mastra/core/workflows")
        return { createStep: (step) => step, createWorkflow: () => chain };
      if (name === "zod") return require("zod");
      if (name in imports) return imports[name];
      // Schema 仅在工作流注册时构建，测试执行实际步骤函数。
      const schema = new Proxy(function () {}, {
        get: () => schema,
        apply: () => schema,
      });
      return new Proxy({}, { get: () => schema });
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
  return steps;
}

test("报告准备策略复用统一检索策略，不在报告流程内重复提词或推荐 IPC", async () => {
  let calls = 0;
  const steps = loadWorkflow(
    "src/modules/report/server/workflows/report-workflow.ts",
    {
      "@/modules/patent-search/server/services/search-formula-generation/service":
        {
          generateFormula: async () => ({ formula: "TIAB=电机" }),
        },
      "@/modules/patent-search/server/services/retrieval-plan/service": {
        buildRetrievalPlan: () => ({}),
      },
      "../../../patent-search/contracts/agent": {
        searchStrategySchema: { parse: (value) => value },
      },
      "../../../patent-search/server/search-strategy/service": {
        generatePatentSearchStrategy: async () => {
          calls++;
          return {
            topic: disclosure.inventionName,
            keywords: disclosure.searchKeywords,
            ipcCodes: ["H02K"],
            keywordGroups: disclosure.searchKeywords.map((keyword) => ({
              keywords: [keyword],
              operator: "AND",
            })),
            rationale: "统一策略服务",
          };
        },
      },
    },
  );
  const prepare = steps.find((step) => step.id === "prepare-report-strategy");
  const result = await prepare.execute({ inputData: { disclosure } });
  assert.deepEqual(
    Array.from(result.strategy.keywords),
    disclosure.searchKeywords,
  );
  assert.deepEqual(Array.from(result.strategy.ipcCodes), ["H02K"]);
  assert.equal(calls, 1);
});

test("检索式工作流复用统一检索策略，用户添加词仍传入策略服务", async () => {
  let request;
  const identitySchema = { parse: (value) => value };
  const steps = loadWorkflow(
    "src/modules/patent-search/server/workflows/search-formula-workflow.ts",
    {
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "../../contracts/search-formula": {
        searchFormulaStrategySchema: identitySchema,
        searchFormulaWorkflowInputSchema: { extend: () => identitySchema },
      },
      "../search-strategy/service": {
        generatePatentSearchStrategy: async (input) => {
          request = input;
          const keywords = input.keywords || disclosure.searchKeywords;
          return {
            topic: disclosure.inventionName,
            keywords,
            keywordGroups: keywords.map((keyword) => ({
              keywords: [keyword],
              operator: "AND",
            })),
            ipcCodes: ["H02K"],
            rationale: "测试",
          };
        },
      },
    },
  );
  const prepare = steps.find(
    (step) => step.id === "form-search-formula-strategy",
  );
  const result = await prepare.execute({
    inputData: { disclosure, template: "keywords-only" },
  });
  assert.deepEqual(
    Array.from(result.strategy.keywords),
    disclosure.searchKeywords,
  );
  assert.equal(request.disclosure, disclosure);
  const manual = await prepare.execute({
    inputData: {
      disclosure,
      keywords: ["用户手动添加词"],
      template: "keywords-only",
    },
  });
  assert.deepEqual(Array.from(manual.strategy.keywords), ["用户手动添加词"]);
  assert.deepEqual(request.keywords, ["用户手动添加词"]);
});
