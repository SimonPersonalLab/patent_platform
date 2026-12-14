require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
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

const strategy = {
  topic: "固态电池",
  keywords: ["固态电池"],
  ipcCodes: ["H01M"],
};
const approval = {
  type: "tool-call-approval",
  payload: {
    toolName: "searchPatentsTool",
    toolCallId: "call-search",
    args: strategy,
  },
};

test("AI 的排除条件与正向词独立传到确认策略，不能用非铅酸替代", async () => {
  const input = { ...strategy, keywords: ["新能源汽车", "电池热管理"], excludedKeywords: ["铅酸电池"], keywordGroups: [
    { keywords: ["新能源汽车"], operator: "AND" }, { keywords: ["电池热管理"], operator: "AND" },
  ] };
  const events = await run({ stream: async () => output([{ ...approval, payload: { ...approval.payload, args: input } }]) }, [], "新能源汽车的电池热管理技术，但要排除铅酸电池");
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.deepEqual(Array.from(confirmed.excludedKeywords), ["铅酸电池"]);
  assert.deepEqual(Array.from(confirmed.keywords), input.keywords);
});

test("模型仍返回非铅酸和锂离子替代词时，服务端按原始排除需求纠正后才提交确认", async () => {
  const wrong = { ...strategy, keywords: ["新能源汽车", "电池热管理", "锂离子电池", "非铅酸"], keywordGroups: [
    { keywords: ["新能源汽车"], operator: "AND" }, { keywords: ["电池热管理"], operator: "AND" }, { keywords: ["锂离子电池", "非铅酸"], operator: "OR" },
  ] };
  const updates = [];
  const original = "新能源汽车的电池热管理技术，但要排除铅酸电池";
  const events = await run({ stream: async () => output([{ ...approval, payload: { ...approval.payload, args: wrong } }]) }, updates, original);
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.deepEqual(Array.from(confirmed.keywords), ["新能源汽车", "电池热管理"]);
  assert.deepEqual(Array.from(confirmed.excludedKeywords), ["铅酸电池"]);
  const saved = updates.find(patch => patch.pendingApproval);
  assert.equal(saved.pendingApproval.originalRequest, original);
  assert.deepEqual(Array.from(saved.pendingApproval.strategy.excludedKeywords), ["铅酸电池"]);
});

test("旧智能体检索路径的 SQL 超时也不得被误标为模型超时", async () => {
  const events = await run({ stream: async () => { throw new Error("本地专利库检索失败：canceling statement due to statement timeout"); } });
  const error = events.find(event => event.type === "error");
  assert.equal(error.code, "patent_search_timeout");
  assert.match(error.message, /专利数据库检索超时/);
  assert.doesNotMatch(error.message, /模型|排队/);
});

test("IPC 推荐失败仍能进入条件确认，空表达式不触发修复且仅保留用户明确 IPC", async () => {
  const warning = "IPC 推荐暂不可用，未自动添加分类号";
  const events = await run({ stream: async () => output([
    { type: "tool-result", payload: { toolName: "recommendIpcTool", result: { items: [], warning } } },
    { ...approval, payload: { ...approval.payload, args: { ...strategy, keywordExpression: "", ipcCodes: ["H01M", "H02J7/00"] } } },
  ]) }, [], "固态电池，IPC H02J7/00");
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.deepEqual(Array.from(confirmed.ipcCodes), ["H02J7/00"]);
  assert.equal(confirmed.keywordExpression, undefined);
  assert(confirmed.warnings.includes(warning));
  assert.equal(events.at(-1).status, "awaiting_approval");
});

test("向量降级诊断随确认结果显示，有效字典候选不被清空，续接后仍保留", async () => {
  const warning = "[IPC_VECTOR_AUTH] IPC 向量服务认证失败，本次仅按字典文字匹配。";
  let calls = 0;
  const events = await run({ stream: async () => {
    calls++;
    return calls === 1 ? output([
      { type: "tool-result", payload: { toolName: "recommendIpcTool", result: { items: [{ code: "H01M", description: "电池" }], warning } } },
    ]) : output([{ ...approval, payload: { ...approval.payload, args: { ...strategy, ipcCodes: ["H01M", "H02J7/00"] } } }]);
  } });
  assert.equal(calls, 2);
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.deepEqual(Array.from(confirmed.ipcCodes), ["H01M"]);
  assert(confirmed.warnings.includes(warning));
});

function output(chunks) {
  return {
    runId: "run-search",
    fullStream: (async function* () {
      yield* chunks;
    })(),
  };
}

test("IPC候选即使只被模型写在提示中，服务端仍自动填入并去除重复确认提示", async () => {
  const codes = ["H01M10/65", "H01M10/60", "B60L58/24", "H10F77/63", "H01M10/6551"];
  const updates = [];
  const events = await run({ stream: async () => output([
    { type: "tool-result", payload: { toolName: "recommendIpcTool", result: { items: codes.map(code => ({ code, description: "字典候选" })) } } },
    { ...approval, payload: { ...approval.payload, args: { ...strategy, ipcCodes: [], warnings: [`IPC 推荐结果包含 ${codes.join("、")}，请确认是否全部使用。`] } } },
  ]) }, updates);
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.deepEqual(Array.from(confirmed.ipcCodes), codes);
  assert.equal(confirmed.warnings?.length || 0, 0);
  assert.deepEqual(Array.from(updates.find(patch => patch.pendingApproval)?.pendingApproval.strategy.ipcCodes), codes);
  assert.equal(events.at(-1).status, "awaiting_approval", "填充IPC不能跳过整体验证和检索确认");
  assert(!events.some(event => event.type === "search-results"));
});

test("跨续接自动填入候选，保留用户IPC、去重并限制10项，忽略非法工具编号", async () => {
  let calls = 0;
  const candidates = ["h01m 10/65", "H01M10/65", "invalid", ...Array.from({ length: 12 }, (_, i) => `H01M10/${100 + i}`)];
  const events = await run({ stream: async () => ++calls === 1 ? output([
    { type: "tool-result", payload: { toolName: "recommendIpcTool", result: { items: candidates.map(code => ({ code })), warning: "[IPC_VECTOR_AUTH] IPC 向量服务认证失败，本次仅按字典文字匹配。" } } },
  ]) : output([{ ...approval, payload: { ...approval.payload, args: { ...strategy, ipcCodes: ["H02J7/00"] } } }]) }, [], "检索固态电池，IPC H02J7/00");
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.equal(calls, 2);
  assert.equal(confirmed.ipcCodes[0], "H02J7/00");
  assert.equal(confirmed.ipcCodes[1], "H01M10/65");
  assert.equal(confirmed.ipcCodes.length, 10);
  assert(!confirmed.ipcCodes.includes("INVALID"));
  assert(confirmed.warnings.some(warning => warning.includes("IPC_VECTOR_AUTH")));
});

test("纯日期请求即使工具错误返回候选也不自动加入IPC限制", async () => {
  const events = await run({ stream: async () => output([
    { type: "tool-result", payload: { toolName: "recommendIpcTool", result: { items: [{ code: "H01M10/65" }] } } },
    approval,
  ]) }, [], "2026年前的专利");
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.equal(confirmed.ipcCodes.length, 0);
  assert.equal(confirmed.keywords.length, 0);
});

function loadRuntime(agent, updates, options = {}) {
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
      Date: options.Date || Date,
      setTimeout,
      clearTimeout,
      require(name) {
        if (name === "../infrastructure/ai/model-error") return require("../../src/infrastructure/ai/model-error.ts");
        if (name === "../modules/conversations/contracts") return require("../../src/modules/conversations/contracts.ts");
        if (name === "@mastra/core/request-context")
          return { RequestContext: class extends Map {} };
        if (name === "ai") return { hasToolCall: () => () => true };
        if (name === "./mastra") return { mastra: { getAgent: () => agent } };
        if (name === "../modules/conversations/server/service")
          return {
            updateConversation: async (_resource, _id, patch, streamId) => {
              updates.push({ ...patch, ...(streamId ? { streamId } : {}) });
              return options.streamId ? { searchResults: patch.searchResults } : undefined;
            },
            touchConversation: options.touchConversation,
            failAbortedConversation: options.failAbortedConversation,
            saveInterruptedQaAnswer: options.saveInterruptedQaAnswer,
            getConversationMessages: async () => ({ messages: [], ragSources: {}, evidenceTurns: [] }),
          };
        if (name === "../modules/qa/server/rag/patent-qa" && options.qa)
          return require("../../src/modules/qa/server/rag/patent-qa.ts");
        if (name === "../modules/patent-search/contracts/agent")
          return require("../../src/modules/patent-search/contracts/agent.ts");
        if (name === "../modules/patent-search/server/search-approval")
          return require("../../src/modules/patent-search/server/search-approval.ts");
        if (
          name.startsWith("../modules/") &&
          !["../modules/qa/server/rag/qa", "../modules/qa/server/rag/patent-qa"].includes(name)
        )
          return require(`../../src/${name.slice(3)}.ts`);
        if (
          [
            "../modules/qa/server/rag/qa",
            "../modules/qa/server/rag/patent-qa",
            "../modules/qa/server/tools/qa-tools",
            "../modules/patent-search/server/services/patent-search/service",
          ].includes(name)
        )
          return {};
        if (name === "@/infrastructure/ai/runtime-config") return require(name);
        throw Error(`unexpected import: ${name}`);
      },
    },
  );
  return exports.createAgentResponse;
}

test("持续产生流片段时按十秒节流心跳，并携带流身份保存状态", async () => {
  let now = 0;
  const touches = [];
  const updates = [];
  const agent = { stream: async () => ({
    runId: "run-search",
    fullStream: (async function* () {
      for (now = 10_000; now <= 190_000; now += 5_000)
        yield { type: "step-start", payload: {} };
      yield approval;
    })(),
  }) };
  const create = loadRuntime(agent, updates, {
    streamId: "stream-1",
    Date: { now: () => now },
    touchConversation: async (...args) => { touches.push([now, ...args]); return true; },
  });
  const stream = create({ conversation: { id: "search-test", title: "检索" }, resourceId: "owner", mode: "search", message: "检索电池", streamId: "stream-1" });
  for await (const _ of stream) { /* 消费流 */ }
  assert.equal(touches.length, 19);
  assert(touches.every((touch, index) => index === 0 || touch[0] - touches[index - 1][0] >= 10_000));
  assert(touches.every((touch) => touch[3] === "stream-1"));
  assert.equal(updates.find((patch) => patch.status === "awaiting_approval").streamId, "stream-1");
});

test("停止挂起的流会中止模型并回收会话，迟到结果不再写入", async () => {
  const { registerStreamOperation, cancelOperation, operationSignal } = require("../../src/infrastructure/operations/cancellation.ts");
  const operation = registerStreamOperation("owner-a3", "operation-a3");
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  let receivedSignal;
  let failed = 0;
  const updates = [];
  const agent = { stream: async (_input, options) => {
    receivedSignal = options.abortSignal;
    assert.equal(operationSignal(), operation.signal);
    assert.equal(options.modelSettings.maxRetries, 1);
    assert.equal(options.modelSettings.timeout.totalMs, 120_000);
    return { messageId: "answer", runId: "run-search", fullStream: (async function* () {
      yield { type: "step-start", payload: {} };
      started();
      await waiting;
      yield approval;
    })() };
  } };
  const create = loadRuntime(agent, updates, {
    streamId: "stream-1", touchConversation: async () => true,
    failAbortedConversation: async () => { failed++; return true; },
  });
  const stream = operation.run(() => create({ conversation: { id: "search-test", title: "检索" }, resourceId: "owner-a3", mode: "search", message: "检索电池", streamId: "stream-1", operation }));
  const events = [];
  const consuming = (async () => { for await (const chunk of stream) events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6))); })();
  await ready;
  await cancelOperation("owner-a3", "operation-a3");
  await consuming;
  assert.equal(receivedSignal.aborted, true);
  assert.equal(failed, 1);
  assert(events.some((event) => event.code === "agent_cancelled"));
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert(!updates.some((patch) => patch.status === "awaiting_approval"));
});

async function interruptQa(chunks) {
  const { registerStreamOperation, cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");
  const operationId = require("node:crypto").randomUUID();
  const operation = registerStreamOperation("partial-owner", operationId);
  let readyResolve;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const saved = [];
  const create = loadRuntime({ stream: async () => ({ messageId: "answer-partial", fullStream: (async function* () {
    for (const text of chunks) yield { type: "text-delta", payload: { text } };
    readyResolve();
    await pending;
  })() }) }, [], {
    qa: true, streamId: "stream-qa", touchConversation: async () => true,
    failAbortedConversation: async (...args) => {
      assert.deepEqual(args, ["partial-owner", "qa-test", "stream-qa"]);
      return true;
    },
    saveInterruptedQaAnswer: async (...args) => { saved.push(args); },
  });
  const stream = operation.run(() => create({ conversation: { id: "qa-test", title: "问答" }, resourceId: "partial-owner", mode: "qa", message: "你好", streamId: "stream-qa", operation }));
  const consuming = (async () => { for await (const _ of stream) {} })();
  await ready;
  await cancelOperation("partial-owner", operationId);
  await consuming;
  release();
  return saved;
}

test("停止问答时保存已收到的正文片段并标记会话失败", async () => {
  assert.deepEqual(await interruptQa(["已收到的回答"]), [
    ["partial-owner", "qa-test", "answer-partial", "已收到的回答"],
  ]);
});

test("中止问答保留句尾和半句，过滤推理、追问及截断的内部标识", async () => {
  for (const suffix of ["<think>内部推理", "<anal", "\n<qa_followups>[", " 71df57fb-e79e-18"]) {
    const saved = await interruptQa(["第一句。", "还有半句", suffix]);
    assert.equal(saved[0][3], "第一句。还有半句");
  }
  assert.deepEqual(await interruptQa(["<reasoning>未结束的推理"]), []);
  const saved = await interruptQa(["已显示的内容。", "readQaPatentTool"]);
  assert.equal(saved[0][3], "已显示的内容。");
});

test("问答中止时保留技术不等式和数字范围", async () => {
  for (const text of ["温度 T < 35 ℃", "公开日期 20260101-20261231"]) {
    const saved = await interruptQa([text]);
    assert.equal(saved[0][3], text);
  }
});

test("流超时后即使模型未返回也结束响应并标记失败", async () => {
  const { registerStreamOperation } = require("../../src/infrastructure/operations/cancellation.ts");
  const operation = registerStreamOperation("timeout-owner", "timeout-operation");
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let failed = 0;
  const create = loadRuntime({ stream: async () => {
    started();
    await pending;
    return output([]);
  } }, [], { streamId: "stream-timeout", failAbortedConversation: async () => { failed++; return true; } });
  const stream = operation.run(() => create({ conversation: { id: "search-test", title: "检索" }, resourceId: "timeout-owner", mode: "search", message: "检索电池", streamId: "stream-timeout", operation }));
  const events = [];
  const consuming = (async () => { for await (const chunk of stream) events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6))); })();
  await ready;
  operation.abort(true);
  await operation.waitForCleanup();
  await consuming;
  assert.equal(failed, 1);
  assert(events.some((event) => event.code === "agent_timeout"));
  release();
});

test("旧流在被接管后恢复输出时不能继续写入会话", async () => {
  const updates = [];
  const create = loadRuntime({ stream: async () => output([approval]) }, updates, {
    streamId: "old-stream",
    touchConversation: async () => false,
  });
  const stream = create({ conversation: { id: "search-test", title: "检索" }, resourceId: "owner", mode: "search", message: "检索电池", streamId: "old-stream" });
  const events = [];
  for await (const chunk of stream) events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  assert(!updates.some((patch) => patch.status === "awaiting_approval"));
  assert(updates.every((patch) => patch.streamId === "old-stream"));
  assert(events.some((event) => event.type === "error"));
});

async function run(agent, updates = [], message = "检索固态电池相关专利") {
  const createAgentResponse = loadRuntime(agent, updates);
  const events = [];
  for await (const chunk of createAgentResponse({
    conversation: { id: "search-test", title: "固态电池" },
    resourceId: "test-owner",
    mode: "search",
    message,
  }))
    events.push(JSON.parse(new TextDecoder().decode(chunk).slice(6)));
  return events;
}

test("模型的流式错误保留原始原因，展示工具协议问题而非统一报错", async () => {
  const events = await run({ stream: async () => output([
    { type: "error", payload: { error: { statusCode: 400, message: "tool_choice requires --enable-auto-tool-choice private-test-key" } } },
  ]) });
  const error = events.find((event) => event.type === "error");
  assert.equal(error.code, "model_tool_calling_rejected");
  assert.match(error.message, /工具调用/);
  assert.doesNotMatch(error.message, /private-test-key/);
  assert.equal(error.retryable, false);
});

test("纯日期需求跳过IPC推荐，即使模型带入旧词也清空后提交确认", async () => {
  const updates = [];
  const events = await run(
    {
      stream: async (_message, options) => {
        assert.equal(
          options.prepareStep({ stepNumber: 0 }).toolChoice.toolName,
          "searchPatentsTool",
        );
        assert.ok(!JSON.stringify(options.context).includes("最近一次已确认"));
        return output([
          {
            ...approval,
            payload: {
              ...approval.payload,
              args: { ...strategy, kind: "I", dateTo: "2026-01-01", excludedKeywords: ["旧主题"] },
            },
          },
        ]);
      },
    },
    updates,
    "2026年前的专利",
  );
  const confirmed = events.find(
    (event) => event.type === "approval-required",
  ).strategy;
  assert.equal(confirmed.keywords.length, 0);
  assert.equal(confirmed.excludedKeywords.length, 0);
  assert.equal(confirmed.ipcCodes.length, 0);
  assert.equal(confirmed.kind, undefined);
  assert.equal(confirmed.dateTo, "2025-12-31");
  assert.equal(updates.at(-1).pendingApproval.strategy.dateTo, "2025-12-31");
});

test("申请日请求不会被模型误写成公开日期，确认前校正且不附加其他日期条件", async () => {
  const events = await run({
    stream: async () => output([{ ...approval, payload: { ...approval.payload, args: {
      ...strategy, dateFrom: "2000-01-01", dateTo: "2026-01-01", appDateFrom: "2010-01-01",
    } } }]),
  }, [], "申请日2026年前的专利");
  const confirmed = events.find((event) => event.type === "approval-required").strategy;
  assert.equal(confirmed.appDateTo, "2025-12-31");
  assert.equal(confirmed.appDateFrom, undefined);
  assert.equal(confirmed.dateFrom, undefined);
  assert.equal(confirmed.dateTo, undefined);
  assert.equal(confirmed.keywords.length, 0);
});

test("仅公开号请求跳过IPC推荐，按原号码提交确认并清除模型夹带的其他条件", async () => {
  const events = await run({ stream: async (_message, options) => {
    assert.equal(options.prepareStep({ stepNumber: 0 }).toolChoice.toolName, "searchPatentsTool");
    return output([{ ...approval, payload: { ...approval.payload, args: { ...strategy, docNumber: "11111111", applicant: "旧申请人", dateTo: "2020-01-01", excludedKeywords: ["旧主题"] } } }]);
  } }, [], "查询公开号 CN107834116B");
  const confirmed = events.find(event => event.type === "approval-required").strategy;
  assert.equal(confirmed.docNumber, "CN107834116B");
  assert.equal(confirmed.excludedKeywords.length, 0);
  assert.equal(confirmed.keywords.length, 0);
  assert.equal(confirmed.ipcCodes.length, 0);
  assert.equal(confirmed.applicant, undefined);
  assert.equal(confirmed.dateTo, undefined);
});

test("数组字符串的分组能进入确认卡片，不再中断筛选条件生成", async () => {
  const groups = [
    { keywords: ["电池"], operator: "AND" },
    { keywords: ["容量检测"], operator: "AND" },
  ];
  const events = await run(
    {
      stream: async () =>
        output([
          {
            ...approval,
            payload: {
              ...approval.payload,
              args: {
                ...strategy,
                keywords: ["电池", "容量检测"],
                keywordGroups: JSON.stringify(groups),
                dateTo: "2025-12-31",
                kind: "I",
              },
            },
          },
        ]),
    },
    [],
    "2026年以前的发明专利，主题为电池容量检测方法",
  );
  const confirmation = events.find(
    (event) => event.type === "approval-required",
  );
  assert.ok(confirmation);
  assert.equal(confirmation.strategy.keywordGroups.length, 2);
  assert.equal(confirmation.strategy.dateTo, "2025-12-31");
  assert.equal(
    events.some((event) => event.type === "error"),
    false,
  );
});

test("辅助推荐后未提交策略：续接只传内部上下文，不伪造用户消息", async () => {
  const calls = [];
  const updates = [];
  const events = await run(
    {
      async stream(message, options) {
        calls.push({ message, options });
        if (calls.length === 1) {
          assert.equal(
            options.prepareStep({ stepNumber: 0 }).toolChoice.toolName,
            "recommendIpcTool",
          );
          assert.equal(
            options.prepareStep({ stepNumber: 1 }).toolChoice,
            "required",
          );
          return output([
            {
              type: "tool-result",
              payload: {
                toolName: "recommendIpcTool",
                result: { items: [{ code: "H01M" }] },
              },
            },
            { type: "text-delta", payload: { text: "已经查到专利" } },
          ]);
        }
        assert.ok(Array.isArray(message));
        assert.equal(message.length, 0);
        assert.equal(options.context[0].role, "system");
        assert.match(options.context[0].content, /原始检索需求/);
        assert.equal(options.requestContext, calls[0].options.requestContext);
        assert.equal(options.toolChoice.toolName, "searchPatentsTool");
        return output([approval]);
      },
    },
    updates,
  );
  assert.equal(calls.length, 2);
  assert.equal(
    calls.filter((call) => typeof call.message === "string").length,
    1,
  );
  assert.equal(
    events.some((event) => event.type === "text-delta"),
    false,
  );
  assert.equal(
    events.some((event) => event.type === "search-results"),
    false,
  );
  assert.equal(
    events.some((event) => event.type === "approval-required"),
    true,
  );
  assert.equal(events.at(-1).status, "awaiting_approval");
  assert.equal(updates.at(-1).pendingApproval.strategy.keywords[0], "固态电池");
});

test("已进入策略确认时，不再发起内部续接", async () => {
  let calls = 0;
  const events = await run({
    stream: async () => {
      calls++;
      return output([approval]);
    },
  });
  assert.equal(calls, 1);
  assert.equal(events.at(-1).status, "awaiting_approval");
});

test("续接仍未调用检索工具时，明确报错且不展示未验证的回答", async () => {
  const updates = [];
  const events = await run(
    {
      stream: async () =>
        output([{ type: "text-delta", payload: { text: "找到100项结果" } }]),
    },
    updates,
  );
  assert.equal(
    events.some(
      (event) => event.type === "text-delta" || event.type === "search-results",
    ),
    false,
  );
  assert.equal(events.at(-1).code, "search_tool_not_executed");
  assert.equal(updates.at(-1).status, "failed");
});

test("旧历史只隐藏精确的内部用户提示，保留真实消息及附件", () => {
  const {
    isInternalSearchMessage,
  } = require("../../src/modules/patent-search/client/history.ts");
  const legacy =
    "继续完成当前专利检索任务。请根据用户原始需求和已经获得的辅助信息，生成完整检索策略并提交用户确认。";
  const content = { format: 2, parts: [{ type: "text", text: legacy }] };
  for (const value of [legacy, content, content.parts, JSON.stringify(content)])
    assert.equal(
      isInternalSearchMessage({ role: "user", content: value }),
      true,
    );
  for (const message of [
    { role: "user", content: "检索固态电池" },
    { role: "assistant", content: legacy },
    { role: "user", content: `为什么出现“${legacy}”` },
    {
      role: "user",
      content: {
        parts: [...content.parts, { type: "file", url: "attachment" }],
      },
    },
    { role: "user", content: null },
  ])
    assert.equal(isInternalSearchMessage(message), false);
});

test("模型上下文隔离旧内部提示，保留原始需求与工具结果，且不改写历史", () => {
  const { searchHistoryProcessor } = require("../../src/modules/patent-search/client/history.ts");
  const prompt = [
    { role: "system", content: "系统检索规则" },
    { role: "user", content: [{ type: "text", text: "检索固态电池" }] },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: "继续完成当前专利检索任务。请根据用户原始需求和已经获得的辅助信息，生成完整检索策略并提交用户确认。",
        },
      ],
    },
    {
      role: "tool",
      content: [{ type: "tool-result", result: { items: ["H01M"] } }],
    },
  ];
  const result = searchHistoryProcessor.processLLMRequest({ prompt });
  assert.deepEqual(result.prompt, [prompt[0], prompt[1], prompt[3]]);
  assert.equal(prompt.length, 4);
});
