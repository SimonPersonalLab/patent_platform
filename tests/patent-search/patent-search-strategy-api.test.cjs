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

function loadModule(filename, imports) {
  const context = {
    exports: {},
    console,
    Buffer,
    File,
    Response,
    Request,
    URL,
    SyntaxError,
    AbortSignal,
    setInterval,
    clearInterval,
    require(name) {
      if (name.startsWith("node:")) return require(name);
      if (name === "@/infrastructure/operations/cancellation") return require(name);
      if (name === "@/infrastructure/ai/preparation-checkpoint") return {
        ...require(name), preparationCheckpoint: (_stage, _input, _parse, action) => action(),
      };
      if (name.endsWith("/disclosure-parse/indexed-parser")) return require(name);
      if (name.endsWith("/preparation-budget"))
        return require("../../src/modules/patent-search/server/preparation-budget.ts");
      if (name in imports) return imports[name];
      if (name === "./keyword-grouping")
        return require("../../src/modules/patent-search/server/search-strategy/keyword-grouping.ts");
      if (name === "@/infrastructure/observability/process-trace")
        return require(name);
      if (name.startsWith("@/modules/") && name.includes("/contracts/"))
        return require(name);
      if (name === "zod") return require("zod");
      if (name === "@/infrastructure/ai/runtime-config" || name === "@/infrastructure/operations/cancellation") return require(name);
      throw new Error(`未替换的外部依赖：${name}`);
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
  return context.exports;
}

const disclosureService = require("../../src/modules/disclosure/server/services/disclosure-parse/service.ts");
const contracts = loadModule(
  "src/modules/patent-search/contracts/search-formula.ts",
  {
    "./retrieval": require("../../src/modules/patent-search/contracts/retrieval.ts"),
    "@/modules/disclosure/server/services/disclosure-parse/service":
      disclosureService,
  },
);
const disclosure = {
  inventionName: "非均匀气隙永磁同步电机",
  technicalField: "电机结构",
  backgroundTechnology: "",
  technicalProblem: "",
  technicalSolution: "电机包括永磁转子和非均匀气隙，转子内部设置磁障和隔磁槽。",
  protectionPoints: "非均匀气隙与隔磁槽",
  beneficialEffects: "",
  keyTechnicalFeatures: [],
  searchKeywords: ["电机", "非均匀气隙"],
  ipcSuggestions: [],
  sourceTextLength: 100,
};
const prepared = {
  disclosure,
  template: "ipc-keywords",
  strategy: {
    keywords: disclosure.searchKeywords,
    ipcCodes: ["H02K1/00"],
    keywordGroups: disclosure.searchKeywords.map((word) => ({
      keywords: [word],
      operator: "AND",
    })),
    rationale: "根据交底书形成候选检索策略",
  },
  generatedFormula: 'TIAB=(("电机") AND ("非均匀气隙")) AND IPC=H02K1/00',
};

for (const [failure, expected] of [
  [Object.assign(new Error("timeout"), { name: "TimeoutError", deadlineScope: "overall" }), /整体超时/],
  [Object.assign(new Error("timeout"), { name: "TimeoutError", deadlineScope: "stage" }), /关键词提取超时/],
  [Object.assign(new Error("gateway error"), { status: 504 }), /关键词提取超时/],
]) {
  test(`关键词失败正确识别超时范围：${expected}`, async () => {
    const service = loadModule("src/modules/patent-search/server/search-strategy/service.ts", {
      "@/modules/disclosure/server/services/disclosure-parse/service": { ...disclosureService, extractDisclosureSearchKeywords: async () => { throw failure; } },
      "@/modules/patent-search/server/services/search-formula-generation/service": { recommendIPC: async () => [] },
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "./keyword-grouping": { groupSearchKeywords: async () => ({}) },
    });
    await assert.rejects(service.generatePatentSearchStrategy({ disclosure: { ...disclosure, searchKeywords: [] }, ipcCodes: ["H02K"] }), (error) => {
      assert.equal(error.name, "DisclosureKeywordsExtractionError");
      assert.match(error.message, expected);
      if (failure.deadlineScope === "stage") assert.match(error.message, /单次等待上限/);
      return true;
    });
  });
}

test("关键词提取与 IPC 推荐同时启动，语义分组等待两者完成，IPC 失败仍可继续", async () => {
  const events = [];
  let finishKeywords, finishIpc;
  const keywordTask = new Promise((resolve) => {
    finishKeywords = resolve;
  });
  const ipcTask = new Promise((resolve) => {
    finishIpc = resolve;
  });
  const service = loadModule(
    "src/modules/patent-search/server/search-strategy/service.ts",
    {
      "@/modules/disclosure/server/services/disclosure-parse/service": {
        ...disclosureService,
        extractDisclosureSearchKeywords: () => {
          events.push("keywords:start");
          return keywordTask;
        },
      },
      "@/modules/patent-search/server/services/search-formula-generation/service":
        {
          recommendIPC: () => {
            events.push("ipc:start");
            return ipcTask;
          },
        },
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "./keyword-grouping": {
        groupSearchKeywords: async (input) => {
          events.push("group:start");
          assert.deepEqual(input.selectedKeywords, disclosure.searchKeywords);
          assert.deepEqual(input.selectedIpcCodes, ["H02K1/27"]);
          return prepared.strategy;
        },
      },
    },
  );
  const diagnosticStages = [];
  const pending = service.generatePatentSearchStrategy(
    {
      disclosure: { ...disclosure, searchKeywords: [] },
    },
    {
      run: async (stage, action) => {
        diagnosticStages.push(stage);
        return action();
      },
    },
  );
  await Promise.resolve();
  assert.deepEqual(events, ["keywords:start", "ipc:start"]);
  finishIpc([{ code: "H02K1/27", description: "具有永久磁体的转子铁芯" }]);
  await Promise.resolve();
  assert.equal(events.includes("group:start"), false);
  finishKeywords(disclosure.searchKeywords);
  const result = await pending;
  assert.deepEqual(Array.from(result.ipcCodes), ["H02K1/27"]);
  assert.equal(result.ipcDescriptions["H02K1/27"], "具有永久磁体的转子铁芯");
  assert.deepEqual(events, ["keywords:start", "ipc:start", "group:start"]);
  assert.deepEqual(diagnosticStages, [
    "extract_keywords",
    "recommend_ipc",
    "strategy_agent",
    "validate_strategy",
  ]);

  const optionalFailure = loadModule(
    "src/modules/patent-search/server/search-strategy/service.ts",
    {
      "@/modules/disclosure/server/services/disclosure-parse/service":
        disclosureService,
      "@/modules/patent-search/server/services/search-formula-generation/service":
        {
          recommendIPC: async () => {
            throw new Error("IPC unavailable");
          },
        },
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "./keyword-grouping": {
        groupSearchKeywords: async () => prepared.strategy,
      },
    },
  );
  const withoutIpc = await optionalFailure.generatePatentSearchStrategy({
    disclosure,
  });
  assert.deepEqual(Array.from(withoutIpc.keywords), disclosure.searchKeywords);
  assert.deepEqual(Array.from(withoutIpc.ipcCodes), []);
});

test("智能体返回空词表和空分组时，仍保留原提取词并按 AND 构建有效策略", async () => {
  const service = loadModule(
    "src/modules/patent-search/server/search-strategy/service.ts",
    {
      "@/modules/disclosure/server/services/disclosure-parse/service":
        disclosureService,
      "@/modules/patent-search/server/services/search-formula-generation/service":
        {
          recommendIPC: async () => [{ code: "H02K1/00" }],
        },
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "./keyword-grouping": {
        groupSearchKeywords: async () => ({
          keywords: [],
          keywordGroups: [],
          ipcCodes: [],
          rationale: "",
        }),
      },
    },
  );
  const strategy = await service.generatePatentSearchStrategy({ disclosure });
  assert.deepEqual(Array.from(strategy.keywords), disclosure.searchKeywords);
  assert.deepEqual(Array.from(strategy.ipcCodes), ["H02K1/00"]);
  assert.equal(strategy.keywordGroups.length, 2);
  assert.ok(strategy.keywordGroups.every((group) => group.operator === "AND"));
  const emptyService = loadModule(
    "src/modules/patent-search/server/search-strategy/service.ts",
    {
      "@/modules/disclosure/server/services/disclosure-parse/service": {
        ...disclosureService,
        extractDisclosureSearchKeywords: async () => [],
      },
      "@/modules/patent-search/server/services/search-formula-generation/service":
        {},
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "../agents/search-formula-agent": {},
    },
  );
  await assert.rejects(
    emptyService.generatePatentSearchStrategy({
      disclosure: { ...disclosure, searchKeywords: [] },
    }),
    { name: "DisclosureKeywordsMissingError" },
  );
});

test("分组忽略取消时仍按总体预算返回待确认策略，保持原词表", async () => {
  const service = loadModule(
    "src/modules/patent-search/server/search-strategy/service.ts",
    {
      "@/modules/disclosure/server/services/disclosure-parse/service":
        disclosureService,
      "@/modules/patent-search/server/services/search-formula-generation/service":
        { recommendIPC: async () => [] },
      "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
      "@/modules/patent-search/domain/keyword-policy": require("../../src/modules/patent-search/domain/keyword-policy.ts"),
      "../../contracts/search-formula": contracts,
      "./keyword-grouping": {
        groupSearchKeywords: () => new Promise(() => {}),
      },
    },
  );
  const {
    withPreparationBudget,
  } = require("../../src/modules/patent-search/server/preparation-budget.ts");
  const result = await withPreparationBudget(
    () =>
      service.generatePatentSearchStrategy({ disclosure, ipcCodes: ["H02K"] }),
    25,
  );
  assert.deepEqual(Array.from(result.keywords), disclosure.searchKeywords);
  assert.match(result.warnings.join("\n"), /分组超时/);
  assert.doesNotMatch(result.rationale, /分组超时/);
  assert.ok(result.keywordGroups.every((group) => group.operator === "AND"));
});

function strategyRoute(workflowFailure, featurePlan) {
  const calls = [];
  const route = loadModule("app/api/agent/patent-search-strategy/route.ts", {
    "@/modules/report/server/feature-search-topic": {
      summarizeSearchTopic: async material => {
        calls.push({ topicInput: material });
        return "转子磁障与隔磁槽";
      },
      resolveSearchTopic: require("../../src/modules/report/server/feature-search-topic.ts").resolveSearchTopic,
    },
    "@/modules/report/server/feature-search-plan": { prepareFeatureSearchPlan: async () => featurePlan, prepareFeatureExtractionPlan: async () => featurePlan },
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "user-1",
    },
    "@/modules/patent-search/contracts/search-formula": contracts,
    "@/modules/disclosure/server/services/disclosure-parse/service": {
      DisclosureParseInputError: disclosureService.DisclosureParseInputError,
      parseDisclosureFile: async (file) => {
        calls.push({ file });
        return disclosure;
      },
      parseDisclosureText: async (text, options) => {
        calls.push({ text, options });
        return disclosure;
      },
    },
    "@/bootstrap/mastra": {
      mastra: {
        getWorkflow: (name) => ({
          createRun: async (options) => ({
            start: async ({ inputData }) => {
              calls.push({ name, options, inputData });
              if (workflowFailure)
                return { status: "failed", error: workflowFailure };
              return {
                status: "success",
                result: { ...prepared, template: inputData.template },
              };
            },
          }),
        }),
      },
    },
  });
  return { ...route, calls };
}

test("直接输入文本复用检索策略和报告特征准备流程，无需上传文件", async () => {
  const text = "电池包采用液冷板连接冷却管路，温度传感器采集电池温度，控制器根据温差调节冷却流量。";
  for (const featureMode of [false, true]) {
    const plan = { mode: "feature-semantic", features: [{ id: "F1", text: "液冷板连接冷却管路", importance: "KEY", isInnovation: false, synonyms: [] }], routes: [{ id: "feature-F1", featureId: "F1", label: "F1", purpose: "SEMANTIC", keywords: [], keywordStatus: "needs_confirmation", keywordMatch: "all", ipcCodes: [], formula: "" }] };
    const route = strategyRoute(undefined, plan);
    const form = new FormData(); form.set("text", text);
    if (featureMode) { form.set("reportMode", "feature-semantic"); form.set("featureOnly", "true"); }
    const response = await route.POST(new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", body: form }));
    assert.equal(response.status, 200);
    assert.equal(route.calls[0].text, text);
    assert.equal(route.calls[0].options.extractKeywords, false);
    assert.equal(route.calls[0].options.minimumTextLength, 20);
    assert.ok(!route.calls.some(call => call.file || call.topicInput));
    assert.ok((await response.json()).disclosure);
  }
});

test("从生成检索式直接切到生成报告只提取技术方案，文件和文本使用同一解析规则", async () => {
  const raw = "背景材料与申请人说明。技术方案如下。" + disclosure.technicalSolution;
  for (const field of ["file", "text"]) {
    const route = strategyRoute();
    const form = new FormData();
    form.set(field, field === "file" ? new File([raw], "电机.txt") : raw);
    form.set("reportMode", "feature-semantic");
    form.set("solutionOnly", "true");
    const response = await route.POST(new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", body: form }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { technicalSolution: disclosure.technicalSolution });
    assert.equal(route.calls.length, 1);
    assert.equal((route.calls[0].file || route.calls[0].options).purpose, "search");
  }
});

test("文本过短、超长及同时传入文件时在解析前拒绝", async () => {
  for (const [text, file] of [["", false], ["过短", false], ["字".repeat(120001), false], ["技术方案".repeat(10), true]]) {
    const route = strategyRoute(); const form = new FormData(); form.set("text", text);
    if (file) form.set("file", new File(["原文"], "材料.txt"));
    const response = await route.POST(new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", body: form }));
    assert.equal(response.status, 400); assert.equal(route.calls.length, 0);
  }
});

test("网页正常请求会自动记录真实处理阶段，不需要单独运行诊断程序", async (t) => {
  const os = require("node:os");
  const path = require("node:path");
  const { readEvents } = require("../../tools/strategy-diagnostics/logs.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "strategy-route-trace-"));
  const previousEnabled = process.env.PROCESS_TRACE_ENABLED;
  const previousDir = process.env.PROCESS_TRACE_DIR;
  const previousInfo = console.info;
  process.env.PROCESS_TRACE_ENABLED = "true";
  process.env.PROCESS_TRACE_DIR = dir;
  console.info = () => {};
  t.after(() => {
    if (previousEnabled === undefined) delete process.env.PROCESS_TRACE_ENABLED;
    else process.env.PROCESS_TRACE_ENABLED = previousEnabled;
    if (previousDir === undefined) delete process.env.PROCESS_TRACE_DIR;
    else process.env.PROCESS_TRACE_DIR = previousDir;
    console.info = previousInfo;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const route = strategyRoute();
  const form = new FormData();
  form.set("file", new File(["synthetic private material"], "sample.docx"));
  const response = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      body: form,
    }),
  );
  assert.equal(response.status, 200);
  const id = response.headers.get("X-Process-Trace-Id");
  assert.ok(id);
  const events = readEvents(dir);
  assert.ok(events.every((event) => event.traceId === id));
  assert.ok(
    events.some((event) => event.stage === "strategy.parse_disclosure_file"),
  );
  assert.ok(events.some((event) => event.stage === "strategy.workflow"));
  assert.ok(
    events.some((event) => event.stage === "strategy.validate_response"),
  );
  assert.equal(events.at(-1).status, "passed");
  assert.ok(!JSON.stringify(events).includes("synthetic private material"));
});

test("关键词确实为空时返回可操作的 422 提示，不再泛报策略失败", async () => {
  const route = strategyRoute({ name: "DisclosureKeywordsMissingError" });
  const response = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ disclosure, template: "ipc-keywords" }),
    }),
  );
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /标题、核心技术方案和技术保护点/);
});

test("统一策略接口接受交底书上传，一次请求完成解析与策略生成", async () => {
  const route = strategyRoute();
  const form = new FormData();
  form.set("file", new File(["电机交底书"], "电机.txt"));
  form.set("template", "keywords-only");
  const response = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      body: form,
    }),
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(route.calls.length, 2);
  assert.equal(route.calls[0].file.fileName, "电机.txt");
  assert.equal(route.calls[0].file.extractKeywords, false);
  assert.equal(route.calls[0].file.purpose, "search");
  assert.equal(route.calls[1].name, "searchFormulaWorkflow");
  assert.equal(route.calls[1].options.resourceId, "user-1");
  assert.equal(result.template, "keywords-only");
  assert.deepEqual(result.strategy.ipcCodes, prepared.strategy.ipcCodes);
});

test("报告和检索式共用的策略接口会将 PDF 交底书交给文件解析器", async () => {
  const route = strategyRoute();
  const form = new FormData();
  form.set("file", new File(["%PDF-synthetic"], "交底书.pdf", { type: "application/pdf" }));
  const response = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      body: form,
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(route.calls[0].file.fileName, "交底书.pdf");
  assert.equal(route.calls[0].file.buffer.toString(), "%PDF-synthetic");
  assert.equal(route.calls[0].file.purpose, "search");
  assert.equal(route.calls[1].name, "searchFormulaWorkflow");
});

test("缺少文件或非法模板不会启动策略工作流", async () => {
  const route = strategyRoute();
  const form = new FormData();
  const response = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      body: form,
    }),
  );
  assert.equal(response.status, 400);
  assert.equal(route.calls.length, 0);
  const invalid = await route.POST(
    new Request("http://localhost/api/agent/patent-search-strategy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ disclosure, template: "invalid" }),
    }),
  );
  assert.equal(invalid.status, 400);
  assert.equal(route.calls.length, 0);
});

test("报告任务接口接收公共策略结果，不重复解析上传文件", async () => {
  let started;
  const route = loadModule("app/api/agent/reports/route.ts", {
    "@/modules/report/server/legacy-workspace": {},
    "@/modules/patent-search/contracts/search-formula": contracts,
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "user-1",
    },
    "@/modules/conversations/server/service": {
      createConversation: async () => ({ id: "conversation-1" }),
      titleFromMessage: (value) => value,
    },
    "@/modules/report/server/task-service": {
      createReportTask: async () => ({ id: "report-1" }),
    },
    "@/modules/report/server/runtime": {
      startReportWorkflow: async (input) => {
        started = input;
        return { id: "report-1", status: "awaiting_approval" };
      },
    },
  });
  const response = await route.POST(
    new Request("http://localhost/api/agent/reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prepared),
    }),
  );
  assert.equal(response.status, 201);
  assert.equal(started.resourceId, "user-1");
  assert.equal(started.disclosure.inventionName, disclosure.inventionName);
  assert.deepEqual(
    JSON.parse(JSON.stringify(started.initialStrategy)),
    prepared.strategy,
  );
  const manualSearch = { topic: "电机", formula: '"电机"', keywords: [], applicant: "某公司" };
  for (const technicalSolution of [disclosure.technicalSolution, undefined]) {
    const changed = await route.POST(new Request("http://localhost/api/agent/reports", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ manualSearch, technicalSolution }),
    }));
    assert.equal(changed.status, 201);
    assert.equal(started.manualSearch.applicant, "某公司");
    assert.equal(started.disclosure.technicalSolution, technicalSolution || "");
    assert.equal(started.disclosure.sourceTextLength, technicalSolution?.length || 0);
  }
});

test("报告专用上传按技术特征准备计划，不进入全局关键词检索式工作流", async () => {
  const plan = { mode: "feature-semantic", features: [{ id: "F1", text: "转子内部设置磁障和隔磁槽", importance: "KEY", isInnovation: false, synonyms: [] }], routes: [{ id: "feature-F1", featureId: "F1", label: "F1", purpose: "SEMANTIC", keywords: ["磁障", "隔磁槽"], keywordMatch: "any", ipcCodes: [], semanticQuery: "转子内部设置磁障和隔磁槽", formula: '(TIAB-DWPI=("磁障" AND "隔磁槽"))' }] };
  const route = strategyRoute(undefined, plan);
  const form = new FormData();
  form.set("file", new File(["技术方案"], "电机.txt"));
  form.set("reportMode", "feature-semantic");
  const response = await route.POST(new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", headers: { "x-report-mode": "feature-semantic" }, body: form }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.retrievalPlan.mode, "feature-semantic");
  assert.equal(result.retrievalPlan.routes[0].featureId, "F1");
  assert.ok(!route.calls.some(call => call.name === "searchFormulaWorkflow"));
  assert.deepEqual(result.strategy.keywords, ["磁障", "隔磁槽"]);
  assert.equal(result.strategy.topic, "转子磁障与隔磁槽");
  assert.deepEqual(route.calls.filter(call => call.topicInput).map(call => call.topicInput), [disclosure]);
  assert.equal(result.disclosure.inventionName, disclosure.inventionName);

  const text = new FormData();
  text.set("text", disclosure.technicalSolution);
  text.set("reportMode", "feature-semantic");
  const fromText = await route.POST(new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", body: text }));
  assert.equal((await fromText.json()).strategy.topic, result.strategy.topic);
  assert.equal(route.calls.filter(call => call.topicInput).length, 2);
});

test("检索式模块按已确认的一级技术特征生成条件并召回，不创建报告任务", async () => {
  const plan = { mode: "feature-semantic", features: [{ id: "F1", text: "用户已核对的技术特征" }] };
  const preparedPlan = { ...plan, preparationStage: "queries", queryScope: "L1" };
  const hits = [{ id: "patent-1" }];
  const retriedFeatures = [];
  let confirmed;
  const route = loadModule("app/api/agent/patent-search-strategy/route.ts", {
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "user-1" },
    "@/modules/patent-search/contracts/search-formula": contracts,
    "@/modules/disclosure/server/services/disclosure-parse/service": disclosureService,
    "@/bootstrap/mastra": { mastra: {} },
    "@/modules/report/server/feature-search-plan": {
      generateFeatureSearchPlan: async (source, input, _generate, _recommend, featureId) => {
        retriedFeatures.push(featureId);
        assert.equal(source.technicalSolution, disclosure.technicalSolution);
        assert.equal(input.features[0].text, plan.features[0].text);
        assert.equal(input.queryScope, "L1");
        return preparedPlan;
      },
      confirmFeatureSearchPlan: (input, source) => {
        assert.equal(source.technicalSolution, disclosure.technicalSolution);
        assert.equal(input.queryScope, "L1");
        return confirmed = { ...input, validated: true };
      },
    },
    "@/modules/report/server/keyword-feature-retriever": {
      searchKeywordFeaturePage: async (plan, cursor) => {
        assert.equal(plan, confirmed);
        assert.equal(cursor, "previous-page");
        return { items: hits, total: 10123, nextCursor: "next-page" };
      },
    },
  });
  const post = (action, retrievalPlan, featureId) => route.POST(new Request("http://localhost/api/agent/patent-search-strategy", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-report-mode": "feature-semantic" },
    body: JSON.stringify({ action, disclosure, retrievalPlan, featureId, cursor: "previous-page" }),
  }));
  const generated = await post("generate-formula-feature-queries", plan);
  assert.equal(generated.status, 200);
  const { retrievalPlan } = await generated.json();
  assert.equal(retrievalPlan.preparationStage, "queries");
  assert.equal((await post("generate-formula-feature-queries", retrievalPlan, "F1")).status, 200);
  assert.deepEqual(retriedFeatures, [undefined, "F1"]);
  const found = await post("search-formula-features", retrievalPlan);
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), { items: hits, total: 10123, nextCursor: "next-page", warnings: [] });
});

test("独立检索式始终校验完整计划，拒绝空路线和未知路线，只在搜索引擎查询所选范围", async () => {
  const { searchKeywordFeaturePage } = require("../../src/modules/report/server/keyword-feature-retriever.ts");
  const { getPatentSearchConfig } = require("../../src/modules/patent-search/server/search/config.ts");
  const config = getPatentSearchConfig({ OPENSEARCH_URL: "http://opensearch.invalid" });
  const plan = { routes: [
    { id: "feature-F1", keywords: ["电机"], ipcCodes: [] },
    { id: "feature-F2", keywords: [], ipcCodes: ["H02K"], searchMode: "ipc" },
  ] };
  let confirmations = 0;
  const requests = [];
  const route = loadModule("app/api/agent/patent-search-strategy/route.ts", {
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "user-1" },
    "@/modules/patent-search/contracts/search-formula": contracts,
    "@/modules/disclosure/server/services/disclosure-parse/service": disclosureService,
    "@/bootstrap/mastra": { mastra: {} },
    "@/modules/report/server/feature-search-plan": {
      confirmFeatureSearchPlan(input) {
        confirmations++;
        assert.equal(input.queryScope, "L1");
        assert.equal(input.routes.length, 2);
        if (!input.routes[0].keywords.length) throw new Error("第一条特征缺少关键词");
        return input;
      },
    },
    "@/modules/report/server/keyword-feature-retriever": {
      searchKeywordFeaturePage: (confirmed, cursor, options) => searchKeywordFeaturePage(confirmed, cursor, {
        ...options, config, request: async (_, body) => {
          requests.push(body);
          return { hits: { total: { value: 10023, relation: "eq" }, hits: [
            { _source: { patent_id: "42" }, matched_queries: ["lexical", "feature-route:1"] },
            { _source: { patent_id: "43" }, matched_queries: ["lexical"] },
          ] } };
        },
      }),
    },
  });
  const post = (routeIds, retrievalPlan = plan) => route.POST(new Request("http://localhost/api/agent/patent-search-strategy", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "search-formula-features", disclosure, retrievalPlan, routeIds }),
  }));
  for (const ids of [null, [], [""], [" "], [1], "feature-F1", ["feature-F2", "unknown"]]) {
    const invalid = await post(ids);
    assert.equal(invalid.status, 422);
    assert.match((await invalid.json()).error, /有效的检索路线/);
  }
  const invalidPlan = { routes: [{ ...plan.routes[0], keywords: [] }, plan.routes[1]] };
  assert.equal((await post(["feature-F2"], invalidPlan)).status, 422);
  assert.equal(confirmations, 8);
  assert.equal(requests.length, 0);
  const selected = await post(["feature-F2", "feature-F2"]);
  assert.equal(selected.status, 200);
  const data = await selected.json();
  assert.equal(data.total, 10023);
  assert.deepEqual(data.items[0].retrievalRouteIds, ["feature-F2"]);
  assert.ok(!("retrievalRouteIds" in data.items[1]));
  assert.equal(requests.length, 1);
  const selectedQuery = requests[0].query.bool.should[0].bool.must[0].bool;
  assert.equal(selectedQuery.should.length, 1);
  assert.match(JSON.stringify(selectedQuery), /H02K/);
  assert.doesNotMatch(JSON.stringify(selectedQuery), /电机/);
});

test("特征确认后使用所属报告生成并保存检索条件，并拒绝并发覆盖", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const task = { id, state: { disclosure }, status: "awaiting_approval", pendingApproval: { kind: "strategy" } };
  const plan = { mode: "feature-semantic", preparationStage: "queries" };
  let persist = true, saved;
  const route = loadModule("app/api/agent/patent-search-strategy/route.ts", {
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "user-1" },
    "@/modules/report/server/task-service": { getReportTask: async (user, reportId) => user === "user-1" && reportId === id ? task : null, savePendingFeaturePlan: async (user, record, value) => { saved = { user, record, value }; return persist; } },
    "@/modules/report/server/feature-search-plan": { generateFeatureSearchPlan: async (source, features) => { assert.equal(source, disclosure); assert.equal(features.features[0].id, "F1"); assert.equal(features.queryScope, "L1"); return plan; } },
    "@/modules/report/server/feature-query-context": { featureQueryContext: record => record.state },
    "@/modules/patent-search/contracts/search-formula": contracts,
    "@/modules/disclosure/server/services/disclosure-parse/service": disclosureService,
    "@/bootstrap/mastra": { mastra: {} },
  });
  const makeRequest = () => new Request("http://localhost/api/agent/patent-search-strategy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "generate-feature-queries", reportId: id, retrievalPlan: { features: [{ id: "F1" }] } }) });
  const response = await route.POST(makeRequest());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).retrievalPlan.preparationStage, "queries");
  assert.equal(saved.user, "user-1");
  persist = false;
  assert.equal((await route.POST(makeRequest())).status, 409);
});

test("报告启动保留公共策略分组并预先构建检索式和检索计划", async () => {
  let started;
  let background;
  const identity = {
    parse: (value) => value,
    safeParse: (value) => ({ success: Boolean(value), data: value }),
  };
  const runtime = loadModule("src/modules/report/server/runtime.ts", {
    "./classification-progress": { withClassificationProgress: (_handler, action) => action() },
    "next/server": { after: (fn) => { background = fn; } },
    "@/modules/patent-search/server/services/retrieval-plan/service": {
      buildRetrievalPlan: () => ({ routes: [{ id: "topic" }] }),
    },
    "@/modules/patent-search/domain/formula-builder": require("../../src/modules/patent-search/domain/formula-builder.ts"),
    "@/modules/patent-search/domain/formula-simplifier": require("../../src/modules/patent-search/domain/formula-simplifier.ts"),
    "../../patent-search/contracts/agent": { searchStrategySchema: identity, searchStrategyFieldsSchema: identity },
    "../contracts": {
      reportWorkflowContextSchema: identity,
      reportSuspendPayloadSchema: identity,
    },
    "./task-service": {
      renewReportLease: async () => true,
      updateReportTask: async (_resource, _id, patch) => ({
        id: "report-1",
        operationId: "operation-1",
        ...patch,
      }),
    },
    "../../../bootstrap/mastra": {
      mastra: {
        getWorkflow: () => ({
          createRun: async () => ({
            start: async ({ inputData }) => {
              started = inputData;
              return { status: "success", result: inputData };
            },
          }),
        }),
      },
    },
  });
  await runtime.startReportWorkflow({
    task: { id: "report-1", workflowRunId: "run-1", operationId: "operation-1" },
    resourceId: "user-1",
    disclosure,
    initialStrategy: prepared.strategy,
  });
  assert.equal(started, undefined);
  await background();
  assert.deepEqual(started.strategy.keywords, prepared.strategy.keywords);
  assert.match(started.generatedFormula, /AND/);
  assert.match(started.generatedFormula, /H02K1\/00/);
  assert.equal(started.retrievalPlan.routes.length, 1);
  assert.equal(started.strategy.topic, disclosure.inventionName);
  await runtime.startReportWorkflow({
    task: { id: "report-2", workflowRunId: "run-2", operationId: "operation-2" },
    resourceId: "user-1",
    disclosure,
    initialStrategy: { ...prepared.strategy, topic: "转子磁障与隔磁槽" },
    initialRetrievalPlan: { mode: "feature-semantic", routes: [] },
  });
  await background();
  assert.equal(started.strategy.topic, "转子磁障与隔磁槽");
  assert.equal(started.disclosure.inventionName, disclosure.inventionName);
});
