require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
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
  QaEvidenceSession,
  qaPatentQuerySchema,
  qaPatentReadSchema,
  requiresPatentLookup,
  requestsPatentMetadataOnly,
} = require("../../src/modules/qa/server/rag/patent-qa.ts");

test("申请前查重问题优先专利库，流程材料问题不强制查库", () => {
  assert.equal(
    requiresPatentLookup(
      "我现在想要申请固态电池方面的专利，请问目前是否有相关专利已经申请",
    ),
    true,
  );
  assert.equal(requiresPatentLookup("有哪些电池相关专利"), true);
  assert.equal(requiresPatentLookup("专利申请材料有哪些"), false);
  assert.equal(requiresPatentLookup("怎么检索专利"), false);
});

test("复现日志中的字符串数组、空可选字段与字符串数量，规范化后执行专利查询", async () => {
  const { session, calls } = setup();
  const result = await session.search({
    docNumber: "",
    keywords: '["固态电池"]',
    keywordMatch: "any",
    applicant: "",
    ipcCodes: "[]",
    dateFrom: "",
    dateTo: "",
    limit: "5",
    sortBy: "",
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(calls[0].keywords, ["固态电池"]);
  assert.deepEqual(calls[0].ipcCodes, []);
  assert.equal(calls[0].limit, 5);
  assert.equal(calls[0].dateFrom, undefined);
  assert.equal(calls[0].applicant, undefined);
  assert.equal(
    qaPatentQuerySchema.safeParse({ keywords: '["固态电池"', limit: "5" })
      .success,
    false,
  );
  assert.equal(
    qaPatentQuerySchema.safeParse({ keywords: "[]", limit: "5" }).success,
    false,
  );
});
const patent = (id = "one") => ({
  id,
  docNumber: "CN123456789A",
  title: "电池热管理",
  applicant: "示例公司",
  appDate: "2023-02-07",
  pubDate: "2024-01-01",
  abstract: "通过冷却回路调节温度。",
});

test("日志中的正文分页参数字符串0规范化为数字，空可选字段省略，非法页码拒绝", () => {
  const input = qaPatentReadSchema.parse({
    ids: ["one"],
    query: "解释完整技术方案",
    section: "all",
    startChunk: "0",
  });
  assert.equal(input.startChunk, 0);
  assert.equal(
    qaPatentReadSchema.parse({
      ids: ["one"],
      query: "",
      section: "",
      startChunk: "",
    }).startChunk,
    undefined,
  );
  for (const startChunk of ["-1", -1, "0.5", 0.5, "NaN", true])
    assert.equal(
      qaPatentReadSchema.safeParse({ ids: ["one"], startChunk }).success,
      false,
    );
});
function setup(overrides = {}, previous = []) {
  const calls = [];
  const deps = {
    search: async (query) => {
      calls.push(query);
      return { total: 1, items: [patent()], limit: 5, offset: 0 };
    },
    materials: async (ids) =>
      new Map(
        ids.map((id) => [
          id,
          {
            id,
            claims: "权利要求内容",
            description: "说明书内容",
            drawings: "",
            availableSections: ["claims", "description"],
          },
        ]),
      ),
    knowledge: async () => ({
      status: "ready",
      query: "流程",
      sources: [{ id: "chunk", number: 1 }],
      context: "资料内容",
    }),
    ...overrides,
  };
  const events = [];
  return {
    session: new QaEvidenceSession(deps, [], previous, (result) =>
      events.push(JSON.parse(JSON.stringify(result))),
    ),
    calls,
    events,
  };
}
test("拒绝无条件查询、通配符、不存在日期和颠倒日期", () => {
  for (const query of [
    {},
    { keywords: ["%"] },
    { applicant: "_" },
    { keywords: ["电池"], dateFrom: "2026-02-30" },
    { keywords: ["电池"], dateFrom: "2026-10-01", dateTo: "2025-01-01" },
  ])
    assert.equal(qaPatentQuerySchema.safeParse(query).success, false);
});

test("一般介绍只取标题摘要，详细了解才批量读取三件正文，章节要求优先", async () => {
  const readBatches = [];
  const { session } = setup({
    search: async () => ({
      items: [patent("a"), patent("b"), patent("c")],
      total: 3,
      limit: 3,
      offset: 0,
    }),
    materials: async (ids) => {
      readBatches.push(ids);
      return new Map(
        ids.map((id) => [
          id,
          {
            claims: `权利要求${id}`,
            description: `说明书${id}`,
            drawings: "",
            availableSections: ["claims", "description"],
          },
        ]),
      );
    },
  });
  session.result.question = "有哪些相关专利，介绍各自特点";
  const result = await session.search({ keywords: ["电池"], limit: 3 });
  assert.equal(readBatches.length, 0);
  assert.ok(result.items.every((item) => !item.material));
  assert.equal((await session.detail(["a"])).status, "error");
  session.result.question = "请详细了解这三件专利";
  await session.preparePatents();
  assert.deepEqual(readBatches, [["a", "b", "c"]]);
  assert.ok(
    session.result.patents.every(
      (item) =>
        item.material.includes("权利要求") && item.material.includes("说明书"),
    ),
  );
  await session.detail(["a"]);
  assert.equal(readBatches.length, 1);
  const metadata = setup({
    materials: async () => {
      throw new Error("不应读取正文");
    },
  }).session;
  metadata.result.question = "仅列出公开号、标题和摘要，不需要正文";
  assert.equal(requestsPatentMetadataOnly(metadata.result.question), true);
  assert.equal(requestsPatentMetadataOnly("请只分析摘要和权利要求"), false);
  assert.equal(
    (await metadata.search({ keywords: ["电池"] })).items[0].material,
    undefined,
  );
  assert.equal(metadata.result.notices.length, 0);
  const claimsOnly = setup().session;
  claimsOnly.result.question = "只看权利要求，不需要说明书";
  const claimsResult = await claimsOnly.search({ keywords: ["电池"] });
  assert.ok(
    claimsResult.items[0].reading.selected.every((p) => p.section === "claims"),
  );
});

test("长篇取证默认同时覆盖权利要求与说明书，正文故障不能冒充成功读取", async () => {
  const s = setup({
    materials: async () =>
      new Map([
        [
          "one",
          {
            claims: "权利要求控制机制。".repeat(3000),
            description: "实施例中的材料配比。".repeat(3000),
          },
        ],
      ]),
  }).session;
  s.result.question = "请详细对比这些专利";
  const found = await s.search({ docNumber: "CN123456789A" });
  assert.ok(
    found.items[0].reading.selected.some((p) => p.section === "claims"),
  );
  assert.ok(
    found.items[0].reading.selected.some((p) => p.section === "description"),
  );
  const failed = setup({
    materials: async () => {
      throw Object.assign(new Error("secret"), { code: "57014" });
    },
  }).session;
  failed.result.question = "请详细了解该专利";
  const partial = await failed.search({ keywords: ["电池"] });
  assert.equal(partial.status, "ready");
  assert.equal(partial.items[0].material, undefined);
  assert.match(failed.result.notices[0], /超时/);
});
test("公开号精确查询保留参数，不擅自添加IPC，结果证据按轮编号", async () => {
  const { session, calls } = setup();
  const found = await session.search({ docNumber: "CN123456789A" });
  assert.equal(found.status, "ready");
  assert.equal(calls[0].docNumber, "CN123456789A");
  assert.deepEqual(calls[0].ipcCodes, []);
  assert.equal(calls[0].limit, 5);
  assert.equal(calls[0].timeoutMs, 15000);
  assert.equal(calls[0].includeTotal, false);
  assert.equal(calls[0].boundedRecall, true);
  assert.equal(found.items[0].number, 1);
  await session.search({ keywords: ["电池"] });
  assert.equal(session.result.patents.length, 1);
});

test("显式公开日排序不能降级成无序样本", async () => {
  const { session, calls } = setup();
  session.result.question = "请按公开日倒序列举最新电池专利";
  await session.search({ keywords: ["电池"], sortBy: "pub_date_desc" });
  assert.equal(calls[0].boundedRecall, false);
  assert.equal(calls[0].sortBy, "pub_date_desc");
});

test("截图中的创新点追问不允许模型额外添加日期排序", async () => {
  const { session, calls } = setup();
  session.result.question = "是否还有其他的电池检测技术，请列举主要创新点";
  await session.search({
    keywords: ["电池检测", "电池测试", "电池性能", "电池故障"],
    keywordMatch: "any",
    limit: 10,
    sortBy: "pub_date_desc",
  });
  assert.equal(calls[0].boundedRecall, true);
});

test("查询超时不能显示为数据库不可用，异常详情不外泄", async () => {
  const { session } = setup({
    search: async () => {
      throw Object.assign(new Error("private SQL"), { code: "57014" });
    },
  });
  const result = await session.search({ keywords: ["电池"] });
  assert.equal(result.status, "error");
  assert.match(result.message, /查询超时/);
  assert.doesNotMatch(result.message, /服务暂不可用|private SQL/);
  assert.match(session.result.notices[0], /不代表数据库未启动/);
  await session.search({ keywords: ["自动泊车"] });
  assert.deepEqual(session.result.notices, [result.message]);
});

test("降级检索返回专利证据并说明检索范围，重复检索不重复提示", async () => {
  const { session } = setup({
    search: async () => ({
      items: [patent()], total: 1, limit: 5, offset: 0,
      degraded: true, effectiveSearchScope: "title_abstract", totalIsExact: false,
    }),
  });
  const result = await session.search({ keywords: ["智驾"] });
  assert.equal(result.status, "ready");
  assert.equal(result.items[0].docNumber, patent().docNumber);
  assert.equal(result.total, undefined);
  assert.match(result.scope, /改查标题和摘要/);
  await session.search({ keywords: ["自动驾驶"] });
  assert.equal(session.result.notices.length, 1);
  assert.match(session.result.notices[0], /改查标题和摘要/);
});

test("连续读页只向模型返回当前页，引用卡片累计保留已读原文", async () => {
  const { session } = setup({
    materials: async () =>
      new Map([
        [
          "one",
          {
            claims: "1.电池系统。" + "连续反馈调节。".repeat(2000),
            description: "实施例内容。",
          },
        ],
      ]),
  });
  await session.search({ keywords: ["电池"] });
  const first = await session.detail(["one"], { startChunk: 0 });
  const next = first.items[0].reading.nextChunk;
  assert.notEqual(next, null);
  const second = await session.detail(["one"], { startChunk: next });
  const firstChunks = first.items[0].reading.selected.map((p) => p.chunk);
  assert.ok(
    second.items[0].reading.selected.every(
      (p) => !firstChunks.includes(p.chunk),
    ),
  );
  assert.ok(
    firstChunks.every((chunk) =>
      session.result.patents[0].reading.selected.some((p) => p.chunk === chunk),
    ),
  );
  assert.ok(session.result.patents[0].material.includes("字符0–"));
  assert.ok(
    session.result.patents[0].reading.selected.length >
      second.items[0].reading.selected.length,
  );
});

test("参考专利卡片渲染元数据、证据片段及追问入口", async () => {
  const vm = require("node:vm");
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const Markdown = (await import("react-markdown")).default;
  const remarkGfm = (await import("remark-gfm")).default;
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync("src/modules/qa/components/chat-message.tsx", "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    {
      exports,
      require(name) {
        if (name === "../modules/conversations/contracts") return require("../../src/modules/conversations/contracts.ts");
        if (name === "../modules/qa/server/rag/input-budget")
          return require("../../src/modules/qa/server/rag/input-budget.ts");
        if (name === "../modules/patents/domain/patent-number")
          return require("../../src/modules/patents/domain/patent-number.ts");
        if (name === "../modules/qa/server/rag/citation-sources")
          return require("../../src/modules/qa/server/rag/citation-sources.ts");
        if (name === "../modules/qa/server/rag/qa-answer")
          return require("../../src/modules/qa/server/rag/qa-answer.ts");
        if (name === "@/shared/utils")
          return { cn: (...values) => values.filter(Boolean).join(" ") };
        if (name === "react-markdown") return { default: Markdown };
        if (name === "remark-gfm") return { default: remarkGfm };
        if (name === "@/modules/patents/components/patent-text") {
          const component = { exports: {} };
          component._compile = (code) => vm.runInNewContext(code, {
            exports: component.exports,
            require: (dependency) => dependency === "../domain/patent-display-text"
              ? require("../../src/modules/patents/domain/patent-display-text.ts") : require(dependency),
          });
          component._compile(ts.transpileModule(fs.readFileSync("src/modules/patents/components/patent-text.tsx", "utf8"), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
          }).outputText);
          return component.exports;
        }
        if (name === "../../../shared/markdown/citations") return require("../../src/shared/markdown/citations.ts");
        return require(name);
      },
    },
  );
  const html = renderToStaticMarkup(
    React.createElement(exports.ChatMessage, {
      message: {
        id: "answer",
        role: "assistant",
        content:
          "| 对比项 | 117872165 [专利1] | 117691095 [专利2] |\n|---|---|---|\n| **技术领域** | 电池测试领域 | 锂离子电池技术领域 |\n| 技术类型 | 测试系统/方法 | 正极材料及其制备方法 |\n\n> 证据范围：仅基于摘要及正文片段，不代表全文结论。",
        rag: {
          status: "disabled",
          query: "",
          sources: [],
          context: "",
          patents: [
            { ...patent(), number: 1 },
            { ...patent("two"), number: 2, docNumber: "117691095", kind: "B" },
          ],
        },
      },
      onAsk: () => {},
    }),
  );
  assert.match(html, /CN123456789A/);
  assert.match(html, /\[专利2\] CN117691095B/);
  assert.match(html, /CN117691095B <sup/);
  assert.match(html, /申请日：/);
  assert.match(html, /2023-02-07/);
  assert.doesNotMatch(html, /公开日：|2024-01-01/);
  assert.match(html, /通过冷却回路/);
  assert.match(html, /解释该专利/);
  assert.match(html, /比较前两件专利/);
  assert.doesNotMatch(html, /知识库未启用/);
  assert.match(html, /<table/);
  assert.match(html, /<thead/);
  assert.equal((html.match(/<th\s/g) || []).length, 3);
  assert.equal((html.match(/<td\s/g) || []).length, 6);
  assert.match(html, /<strong>技术领域<\/strong>/);
  assert.match(html, /overflow-x-auto/);
  assert.match(html, /<blockquote/);
});
test("上轮第二件专利重新读取生成本轮编号，只允许读取已知ID", async () => {
  const { session } = setup({}, [{ ...patent("two"), number: 2 }]);
  assert.equal((await session.detail(["guessed"])).status, "error");
  const found = await session.detail(["two"]);
  assert.equal(found.items[0].id, "two");
  assert.equal(found.items[0].number, 1);
  assert.match(found.items[0].material, /权利要求内容/);
});
test("知识库故障不阻断专利查询，零结果与故障分开", async () => {
  const { session } = setup({
    knowledge: async () => {
      throw Error("secret");
    },
  });
  const failed = await session.knowledge("流程");
  assert.equal(failed.status, "error");
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
  assert.equal((await session.search({ keywords: ["电池"] })).status, "ready");
  const empty = setup({
    search: async () => ({ total: 0, items: [], limit: 5, offset: 0 }),
  }).session;
  assert.equal((await empty.search({ keywords: ["电池"] })).status, "empty");
  assert.equal(empty.result.notices.length, 0);
});
test("混合来源相互保留，知识库重复调用保持引用稳定，五次调用限制", async () => {
  const { session } = setup();
  await session.search({ keywords: ["电池"] });
  await session.knowledge("流程");
  await session.knowledge("其他流程");
  assert.equal(session.result.query, "流程");
  assert.equal(session.result.patents[0].number, 1);
  assert.equal(session.result.sources[0].number, 1);
  await session.detail(["one"]);
  await session.detail(["one"]);
  await assert.rejects(session.search({ keywords: ["电池"] }), /上限/);
});
test("会话数据隔离，正文长度受限，缺失正文保留摘要", async () => {
  const a = setup({
    materials: async () =>
      new Map([
        [
          "one",
          { claims: "甲".repeat(20000), description: "乙".repeat(20000) },
        ],
      ]),
  }).session;
  await a.search({ keywords: ["电池"] });
  const b = setup().session;
  assert.equal((await b.detail(["one"])).status, "error");
  assert.ok((await a.detail(["one"])).items[0].material.length < 9100);
  const missing = setup({ materials: async () => new Map() }, [
    { ...patent(), number: 1 },
  ]).session;
  assert.equal((await missing.detail(["one"])).items[0].material, "");
  assert.equal(missing.result.patents[0].abstract, patent().abstract);
});

test("绑定分析对象后，拒绝扩大检索；引用上限不能误报数据库故障", async () => {
  const focused = setup({}, [{ ...patent("target"), number: 1 }]);
  focused.session.focusPatents(["target"]);
  const blocked = await focused.session.search({
    keywords: ["电池", "检测"],
    keywordMatch: "any",
    limit: 10,
  });
  assert.equal(blocked.status, "error");
  assert.equal(focused.calls.length, 0);
  assert.equal((await focused.session.detail(["target"])).status, "ready");
  const full = setup(
    {
      search: async () => ({
        items: Array.from({ length: 10 }, (_, i) => patent(`candidate${i}`)),
        total: 10,
        limit: 10,
        offset: 0,
      }),
    },
    [{ ...patent("target"), number: 1 }],
  ).session;
  const [, detail] = await Promise.all([
    full.search({ keywords: ["检测"] }),
    full.detail(["target"]),
  ]);
  assert.equal(detail.status, "error");
  assert.match(detail.message, /为控制大模型上下文长度/);
  assert.match(detail.message, /专利检索.*检索更多相关专利/);
  assert.match(detail.message, /已有资料仍可用于本轮回答/);
});

test("部分召回条数不能冒充完整命中数量", async () => {
  const { session, calls } = setup({
    search: async () => ({
      total: 1,
      totalIsExact: false,
      items: [patent()],
      limit: 5,
      offset: 0,
    }),
  });
  const found = await session.search({ keywords: ["电池"] });
  assert.equal(found.total, undefined);
  assert.equal(found.returnedCount, 1);
});

test("通用问答流传递工具上下文，推送并保存每轮专利来源", async () => {
  const vm = require("node:vm");
  const saved = [];
  const chosen = [];
  const queryLog = [];
  const corrections = [];
  let recalledHistory = { messages: [] };
  const agent = {
    async stream(message, options) {
      const session = options.requestContext.get("qaEvidenceSession");
      assert.ok(session instanceof QaEvidenceSession);
      assert.equal(
        options.prepareStep({ stepNumber: 0 }).toolChoice.toolName,
        "queryQaPatentsTool",
      );
      assert.equal(options.prepareStep({ stepNumber: 1 }).toolChoice, "auto");
      assert.equal(options.prepareStep({ stepNumber: 6 }).toolChoice, "none");
      assert.match(options.context[0].content, /上一轮参考专利/);
      return {
        messageId: "answer-1",
        fullStream: (async function* () {
          yield {
            type: "tool-call",
            payload: { toolName: "queryQaPatentsTool" },
          };
          await session.search({ keywords: ["电池"] });
          yield {
            type: "tool-result",
            payload: { toolName: "queryQaPatentsTool", result: {} },
          };
          yield {
            type: "text-delta",
            payload: { text: '采用冷却回路。[专利1]\n<qa_followups>["该专利的冷却回路如何工作？","该技术适合哪些电池类型？","该专利与传统风冷技术有什么区别？"]</qa_followups>' },
          };
        })(),
      };
    },
  };
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync("src/bootstrap/agent-runtime.ts", "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      TextEncoder,
      ReadableStream,
      process,
      console,
      require(name) {
        if (name === "@/infrastructure/ai/runtime-config") return require("../../src/infrastructure/ai/runtime-config.ts");
        if (name === "../modules/patent-search/domain/exclusion-policy") return require("../../src/modules/patent-search/domain/exclusion-policy.ts");
        if (name === "../modules/patent-search/server/search-strategy/intent") return require("../../src/modules/patent-search/server/search-strategy/intent.ts");
        if (name === "../infrastructure/ai/model-error") return require("../../src/infrastructure/ai/model-error.ts");
        if (name === "../modules/qa/server/rag/input-budget")
          return require("../../src/modules/qa/server/rag/input-budget.ts");
        if (name === "../modules/qa/server/rag/qa-answer")
          return require("../../src/modules/qa/server/rag/qa-answer.ts");
        if (name === "../modules/qa/server/rag/citation-sources")
          return require("../../src/modules/qa/server/rag/citation-sources.ts");
        if (name === "../modules/patents/domain/patent-number")
          return require("../../src/modules/patents/domain/patent-number.ts");
        if (name === "@mastra/core/request-context")
          return { RequestContext: class extends Map {} };
        if (name === "ai") return { hasToolCall: () => () => true };
        if (name === "../modules/qa/server/rag/patent-qa")
          return { QaEvidenceSession, requiresPatentLookup };
        if (name === "../modules/qa/server/tools/qa-tools")
          return { qaEvidenceContextKey: "qaEvidenceSession" };
        if (name === "../modules/qa/server/rag/qa")
          return {
            prepareQaContext: async () => {
              throw Error("不应强制访问知识库");
            },
          };
        if (name === "../modules/patent-search/server/services/patent-search/service" || name === "../modules/patents/server/repository")
          return {
            getPatentComparisonMaterials: async (ids) =>
              new Map(
                ids.map((id) => [
                  id,
                  {
                    claims: "性能测试分配单元根据测试反馈调整检测比例。",
                    description: "包含电学和物理性能检测。",
                    drawings: "",
                    availableSections: ["claims", "description"],
                  },
                ]),
              ),
            searchQaPatents: async (query) => {
              queryLog.push(query);
              return {
                total: 1,
                items: [
                  ["117458012", "107783062"].includes(query.docNumber)
                    ? {
                        ...patent(`id-${query.docNumber}`),
                        docNumber: query.docNumber,
                      }
                    : patent(),
                ],
                limit: 5,
                offset: 0,
              };
            },
          };
        if (name === "../modules/patent-search/contracts/agent")
          return require("../../src/modules/patent-search/contracts/agent.ts");
        if (name === "../modules/patent-search/server/search-approval") return {};
        if (name === "./mastra")
          return {
            mastra: {
              getAgent: (key) => {
                chosen.push(key);
                return agent;
              },
            },
          };
        if (name === "../modules/conversations/server/service")
          return {
            getConversationMessages: async () => recalledHistory,
            updateConversation: async () => {},
            saveQaSources: async (...args) => saved.push(args),
            saveQaAnswerCorrection: async (...args) => corrections.push(args),
          };
        if (name === "../modules/patent-search/domain/request-policy")
          return require("../../src/modules/patent-search/domain/request-policy.ts");
        throw Error(`unexpected import: ${name}`);
      },
    },
  );
  const events = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "c1", title: "问答" },
    resourceId: "owner",
    message: "查询电池专利",
    mode: "auto",
  }))
    events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.equal(chosen[0], "qaAgent");
  assert.ok(
    events.some(
      (event) =>
        event.type === "rag-sources" &&
        event.data.patents[0].docNumber === patent().docNumber,
    ),
  );
  assert.ok(events.some((event) => event.type === "text-delta"));
  assert.equal(events.at(-1).status, "completed");
  assert.equal(saved[0][2], "answer-1");
  assert.equal(saved[0][3].patents[0].number, 1);
  assert.equal(saved[0][3].followUpQuestions.length, 3);
  assert.equal(saved[0][3].followUpQuestions[0], "该专利的冷却回路如何工作？");
  assert.ok(events.filter((event) => event.type === "text-delta" || event.type === "text-replace").every((event) => !event.content.includes("qa_followups")));

  // 模型只返回工具调用而没有正文时，仍须提供并保存有证据的回答。
  agent.stream = async (_message, options) => ({
    messageId: "answer-2",
    fullStream: (async function* () {
      await options.requestContext
        .get("qaEvidenceSession")
        .search({ keywords: ["固态电池"] });
    })(),
  });
  const fallbackEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "c1", title: "问答" },
    resourceId: "owner",
    message: "是否有固态电池相关专利",
    mode: "qa",
  }))
    fallbackEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.match(
    fallbackEvents.find((event) => event.type === "text-delta").content,
    /专利1/,
  );
  assert.match(saved.at(-1)[3].fallbackAnswer, /本地专利库/);

  // 检索未产生资料且没有正文时，用无工具续写流式回答。
  agent.stream = async (message, options) => options.toolChoice === "none" ? ({
    messageId: "answer-3-direct",
    fullStream: (async function* () {
      assert.deepEqual(Array.from(message), []);
      yield { type: "text-delta", payload: { text: "固态电池采用固态电解质。" } };
      yield { type: "text-delta", payload: { text: "可以从电解质和界面设计两个方向了解。" } };
    })(),
  }) : ({
    messageId: "answer-3",
    fullStream: (async function* () {
      yield {
        type: "tool-error",
        payload: { toolName: "queryQaPatentsTool", error: "validation failed" },
      };
    })(),
  });
  const failureEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "c1", title: "问答" },
    resourceId: "owner",
    message: "是否有固态电池相关专利",
    mode: "qa",
  }))
    failureEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.deepEqual(
    failureEvents.filter((event) => event.type === "text-delta").map((event) => event.content),
    ["固态电池采用固态电解质。", "可以从电解质和界面设计两个方向了解。"],
  );
  assert.equal(failureEvents.at(-1).status, "completed");

  // 全新会话只给号码，服务端在模型执行前取得证据，不依赖旧列表或模型补号。
  agent.stream = async (_message, options) => {
    assert.equal(
      options.requestContext.get("qaEvidenceSession").result.patents.length,
      1,
    );
    assert.equal(options.prepareStep({ stepNumber: 0 }).toolChoice, "auto");
    assert.match(options.context[0].content, /已按用户原始号码执行精确查询/);
    return {
      messageId: "answer-new",
      fullStream: (async function* () {
        yield {
          type: "text-delta",
          payload: { text: "依据已检索专利解释。[专利1]" },
        };
      })(),
    };
  };
  const directEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "new-thread", title: "新对话" },
    resourceId: "owner",
    message: "请解释专利117872165的技术方案。",
    mode: "qa",
  }))
    directEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.equal(queryLog.at(-1).docNumber, "117872165");
  assert.deepEqual(queryLog.at(-1).keywords, []);
  assert.equal(directEvents.at(-1).status, "completed");

  const previousRag = {
    status: "disabled",
    query: "",
    context: "",
    sources: [],
    patents: [{ ...patent(), number: 1, material: "已保存的权利要求原文" }],
  };
  recalledHistory = {
    messages: [
      { id: "old-answer", role: "assistant", content: "第一轮解释[专利1]" },
    ],
    ragSources: { "old-answer": previousRag },
  };
  const callsBeforeFollowup = queryLog.length;
  agent.stream = async (_message, options) => {
    assert.match(
      options.requestContext.get("qaEvidenceSession").result.patents[0]
        .material,
      /根据测试反馈/,
    );
    return {
      messageId: "followup-answer",
      fullStream: (async function* () {
        yield {
          type: "text-delta",
          payload: { text: "核心权利要求……[专利1]" },
        };
      })(),
    };
  };
  const followupEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "c1", title: "追问" },
    resourceId: "owner",
    message: "该专利核心权利要求是什么",
    mode: "qa",
  }))
    followupEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.equal(queryLog.length, callsBeforeFollowup);
  assert.equal(
    followupEvents.filter((event) => event.type === "rag-sources").at(-1).data
      .patents[0].docNumber,
    patent().docNumber,
  );
  assert.equal(saved.at(-1)[2], "followup-answer");
  assert.match(saved.at(-1)[3].patents[0].material, /根据测试反馈/);

  // 复现截图：已定位专利，模型却只输出结束语。必须替换为与本问题相关的证据。
  recalledHistory = { messages: [] };
  agent.stream = async (_message, options) => {
    assert.equal(options.inputProcessors[0].id, "qa-current-question");
    assert.ok(
      options
        .prepareStep({ stepNumber: 0 })
        .activeTools.includes("readQaPatentTool"),
    );
    assert.ok(
      !options
        .prepareStep({ stepNumber: 1 })
        .activeTools.includes("queryQaKnowledgeTool"),
    );
    assert.match(
      options.requestContext.get("qaEvidenceSession").result.patents[0]
        .material,
      /根据测试反馈/,
    );
    return {
      messageId: "closing-answer",
      fullStream: (async function* () {
        yield {
          type: "text-delta",
          payload: {
            text: "请问还有其他问题需要帮助吗？例如关于这篇专利的其他技术细节。",
          },
        };
      })(),
    };
  };
  const closingEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "new-thread", title: "解释专利" },
    resourceId: "owner",
    message: "请解释专利117872165的技术方案。",
    mode: "qa",
  }))
    closingEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  const replacement = closingEvents.find(
    (event) => event.type === "text-replace",
  );
  assert.match(replacement.content, /根据测试反馈/);
  assert.match(replacement.content, /模型未完成所要求的解读/);
  assert.equal(saved.at(-1)[3].fallbackAnswer, replacement.content);
  assert.equal(corrections.at(-1)[2], "closing-answer");
  assert.equal(corrections.at(-1)[3], replacement.content);

  // 第7轮“评估其”：即使上轮污染成10件，也从用户明确的两号码重新精确定位。
  recalledHistory = {
    messages: [
      { role: "user", content: "请比较专利117458012与107783062" },
      { id: "old-pool", role: "assistant", content: "已有候选" },
    ],
    ragSources: {
      "old-pool": {
        status: "disabled",
        sources: [],
        query: "",
        context: "",
        patents: Array.from({ length: 10 }, (_, i) => ({
          ...patent(`old${i}`),
          number: i + 1,
        })),
      },
    },
  };
  const beforeAssessment = queryLog.length;
  agent.stream = async (_message, options) => {
    const session = options.requestContext.get("qaEvidenceSession");
    assert.deepEqual(
      session.result.patents.map((p) => p.docNumber),
      ["117458012", "107783062"],
    );
    assert.ok(
      session.result.patents.every(
        (p) => p.material.includes("权利要求") && p.material.includes("说明书"),
      ),
    );
    assert.ok(
      !options
        .prepareStep({ stepNumber: 0 })
        .activeTools.includes("queryQaPatentsTool"),
    );
    assert.equal(
      (await session.search({ keywords: ["电池", "检测"] })).status,
      "error",
    );
    return {
      messageId: "assessment",
      fullStream: (async function* () {
        yield {
          type: "text-delta",
          payload: {
            text: "专利117458012的技术特点和应用价值；专利107783062的技术特点和应用价值。",
          },
        };
      })(),
    };
  };
  const assessmentEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "c1", title: "独立评估" },
    resourceId: "owner",
    message: "独立评估其创新性和应用价值。",
    mode: "qa",
  }))
    assessmentEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert.deepEqual(
    queryLog.slice(beforeAssessment).map((q) => q.docNumber),
    ["117458012", "107783062"],
  );
  assert.equal(saved.at(-1)[3].patents.length, 2);
  assert.equal(assessmentEvents.at(-1).status, "completed");

  // 工具步骤中的文本不能流入用户答案；最终答复仍含内部标识时清理并保存修正版。
  recalledHistory = { messages: [] };
  agent.stream = async () => ({
    messageId: "public-answer",
    fullStream: (async function* () {
      yield {
        type: "text-delta",
        payload: {
          text: "我先读取权利要求，工具每次最多两件。\nCN117872165 → id: e02056be-f433-400d-a80f-d468bbd39c67",
        },
      };
      yield { type: "tool-call", payload: { toolName: "readQaPatentTool" } };
      yield {
        type: "tool-result",
        payload: { toolName: "readQaPatentTool", result: { status: "ready" } },
      };
      yield {
        type: "text-delta",
        payload: {
          text: "CN117872165 → id: e02056be-f433-400d-a80f-d468bbd39c67\n## 技术方案\n该系统依据测试反馈调节检测任务比例。[专利1]",
        },
      };
    })(),
  });
  const publicEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "public", title: "技术方案" },
    resourceId: "owner",
    message: "请解释专利117872165的技术方案",
    mode: "qa",
  }))
    publicEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  const visible = publicEvents
    .filter(
      (event) => event.type === "text-delta" || event.type === "text-replace",
    )
    .map((event) => event.content)
    .join("");
  assert.match(visible, /反馈调节/);
  assert.doesNotMatch(visible, /我先|e02056be|每次最多/);
  assert.equal(corrections.at(-1)[2], "public-answer");
  assert.equal(saved.at(-1)[3].fallbackAnswer, visible);

  // 框架把处理器异常包装为通用流错误时，仍须向页面传递原始预算原因。
  recalledHistory = { messages: [] };
  agent.stream = async (_message, options) => ({
    fullStream: (async function* () {
      try {
        options.inputProcessors[0].processLLMRequest({
          prompt: [{ role: "user", content: "中文".repeat(30000) }],
        });
      } catch {
        yield {
          type: "error",
          payload: { message: "wrapped workflow failure" },
        };
      }
    })(),
  });
  const budgetEvents = [];
  for await (const chunk of exports.createAgentResponse({
    conversation: { id: "budget", title: "预算" },
    resourceId: "owner",
    message: "解释技术方案",
    mode: "qa",
  }))
    budgetEvents.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  const errorEvent = budgetEvents.find((event) => event.type === "error");
  assert.equal(errorEvent.code, "qa_input_budget_exceeded");
  assert.match(errorEvent.message, /超出问答输入预算/);
});
