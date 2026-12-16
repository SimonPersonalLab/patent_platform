require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const historyExports = {};
const messageExports = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/conversations/domain/chat-message-identity.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: messageExports });
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync("src/modules/patent-search/client/result-history.ts", "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText,
  { exports: historyExports },
);

// 执行页面实际的入口函数，验证历史会话与新建入口的状态转换。
const source = ts.createSourceFile(
  "page.tsx",
  fs.readFileSync("src/modules/workspace/components/assistant-workspace.tsx", "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
function workspace(saved = true) {
  const state = {
    AbortSignal,
    isLoading: false,
    searchActivity: null,
    disclosureBusy: false,
    reportBusy: false,
    analysisBusy: false,
    formulaBusy: false,
    approval: null,
    startingNewChat: { current: false },
    disclosureOpen: false,
    selectedReportConversationId: null,
    activeReportConversationId: null,
    disclosureRef: { current: { flushDraft: async () => saved } },
    toast: { error() {} },
    chatSessions: { current: {} },
    mode: "qa",
    messages: [],
    conversationId: null,
    loadingConversation: null,
    conversationLoadError: null,
    results: [],
    searchSnapshot: null,
    requestedConversationId: null,
    readLatestPatentSearchResult: historyExports.readLatestPatentSearchResult,
    uniqueMessagesById: messageExports.uniqueMessagesById,
    conversations: [],
    extractHistoryText: (content) => content,
    EMPTY_SEARCH_MESSAGE: "检索结果为空",
  };
  const context = vm.createContext(state);
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name.getText(source);
      if (name === "workspaceRunning" || name === "workspaceBusy") {
        const evaluate = vm.runInContext(`() => (${node.initializer.getText(source)})`, context);
        Object.defineProperty(state, name, { get: evaluate });
      }
      if (
        [
          "switchChatMode",
          "openDisclosure",
          "openReport",
          "startNewDisclosure",
          "startNewReport",
          "openInlineTool",
          "createTask",
          "handleSelectConversation",
        ].includes(name)
      ) {
        const code = node.initializer.getText(source);
        for (const [, setter] of code.matchAll(/\b(set[A-Z]\w*)\(/g)) {
          const key = setter[3].toLowerCase() + setter.slice(4);
          state[setter] = (value) => {
            state[key] =
              typeof value === "function" ? value(state[key] ?? 0) : value;
          };
        }
        vm.runInContext(
          ts.transpileModule(`globalThis.${name} = ${code}`, {
            compilerOptions: { target: ts.ScriptTarget.ES2022 },
          }).outputText,
          context,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return state;
}

test("新建任务可从任意工作区直接进入三种检索工具，每次都从空白开始", async () => {
  const s = workspace();
  s.openInlineTool("analysis", "saved-analysis");
  for (const tool of ["formula", "search", "report", "report"]) {
    const previous = s.reportSessionKey ?? 0;
    await s.createTask(tool);
    assert.equal(s.reportTool, tool);
    assert.equal(s.reportSessionKey, previous + 1);
    assert.equal(s.selectedReportConversationId, null);
    assert.equal(s.activeReportConversationId, null);
    assert.equal(s.reportOpen, true);
    assert.equal(s.inlineTool, null);
    assert.equal(s.disclosureOpen, false);
  }
  s.openReport("saved-report");
  await s.createTask("search");
  assert.equal(s.selectedReportConversationId, null);
  assert.equal(s.reportTool, "search");
});

test("从问答重新打开检索报告默认进入生成检索式，保留未提交的草稿", async () => {
  const state = workspace();
  for (const tool of ["search", "report"]) {
    await state.createTask(tool);
    const session = state.reportSessionKey;
    state.switchChatMode("qa");
    state.openReport();
    assert.equal(state.reportOpen, true);
    assert.equal(state.reportTool, "formula");
    assert.equal(state.reportSessionKey, session);
  }
});

test("从检索报告新建交底书、解析和问答时，进入所选工具并清空对应历史", async () => {
  const s = workspace();
  s.openReport("saved-report");
  await s.createTask("disclosure");
  assert.equal(s.disclosureOpen, true);
  assert.equal(s.reportOpen, false);
  assert.equal(s.selectedDisclosureId, null);
  await s.createTask("analysis");
  assert.equal(s.inlineTool, "analysis");
  assert.equal(s.analysisConversationId, null);
  assert.equal(s.disclosureOpen, false);
  s.messages = [{ content: "上次问答" }];
  s.conversationId = "saved-qa";
  await s.createTask("qa");
  assert.equal(s.inlineTool, null);
  assert.equal(s.mode, "qa");
  assert.equal(s.conversationId, null);
  assert.equal(s.messages.length, 0);
  assert.equal(s.chatSessionKey, 1);
});

test("保存交底书失败、任务执行或历史加载中不会被新建任务替换", async () => {
  for (const condition of [{}, { isLoading: true }, { loadingConversation: "reading" }]) {
    const s = workspace(false);
    await s.openDisclosure("keep-draft");
    Object.assign(s, condition);
    for (const task of ["qa", "analysis", "disclosure", "formula", "search", "report"]) {
      await s.createTask(task);
      assert.equal(s.selectedDisclosureId, "keep-draft");
      assert.equal(s.disclosureOpen, true);
      assert.equal(s.startingNewChat.current, false);
    }
  }
});

for (const tool of ["analysis", "search_formula"]) {
  test(`${tool}: 历史 → 返回问答 → 功能按钮新建`, () => {
    const s = workspace();
    const key =
      tool === "analysis" ? "analysisConversationId" : "formulaConversationId";
    const session = tool === "analysis" ? "analysisKey" : "formulaKey";
    s.openInlineTool(tool, "history-id");
    assert.equal(s[key], "history-id");
    s.switchChatMode("qa");
    const previous = s[session];
    s.openInlineTool(tool);
    assert.equal(s[key], null);
    assert.equal(s[session], previous + 1);
  });
}

test("检索报告和交底书：新建清空历史 ID 并重新挂载", async () => {
  for (const kind of ["Report", "Disclosure"]) {
    const s = workspace();
    await s[`open${kind}`]("history-id");
    s.switchChatMode("qa");
    await s[`open${kind}`]();
    assert.equal(
      s[
        kind === "Report"
          ? "selectedReportConversationId"
          : "selectedDisclosureId"
      ],
      null,
    );
    assert.equal(
      s[kind === "Report" ? "reportSessionKey" : "disclosureSessionKey"],
      1,
    );
  }
});

test("交底书保存失败时不清空原会话", async () => {
  const s = workspace(false);
  await s.openDisclosure("history-id");
  await s.openDisclosure();
  assert.equal(s.selectedDisclosureId, "history-id");
  assert.equal(s.disclosureSessionKey, undefined);
});

test("专利检索功能按钮不恢复上次检索，返回问答仍保留问答内容", () => {
  const s = workspace();
  s.messages = [{ content: "当前问答" }];
  s.chatSessions.current.search = {
    conversationId: "old-search",
    messages: [{ content: "历史检索" }],
    results: [1],
  };
  s.switchChatMode("search", true);
  assert.equal(s.conversationId, null);
  assert.equal(s.messages.length, 0);
  assert.equal(s.results.length, 0);
  s.switchChatMode("qa");
  assert.equal(s.messages[0].content, "当前问答");
});

test("恢复检索会话时等待历史读取，再一起恢复消息和结果", async () => {
  const s = workspace();
  let resolve;
  s.fetch = () =>
    new Promise((done) => {
      resolve = done;
    });
  const restoring = s.handleSelectConversation("search-history");
  assert.equal(s.loadingConversation, "search-history");
  assert.equal(s.conversationId, null);
  resolve({
    ok: true,
    json: async () => ({
      conversation: { type: "search", pendingApproval: null },
      messages: [{ id: "query", role: "user", content: "汽车电池" }],
      searchResults: { items: [{ id: "patent-1" }] },
    }),
  });
  await restoring;
  assert.equal(s.loadingConversation, null);
  assert.equal(s.conversationLoadError, null);
  assert.equal(s.conversationId, "search-history");
  assert.equal(s.mode, "search");
  assert.equal(s.results[0].id, "patent-1");
  assert.equal(s.messages[0].content, "汽车电池");
});

test("历史接口返回重复消息 ID 时，主界面仅恢复一条最新消息", async () => {
  const s = workspace();
  s.fetch = async () => ({ ok: true, json: async () => ({
    conversation: { type: "qa", pendingApproval: null },
    messages: [
      { id: "same-id", role: "assistant", content: "部分回答" },
      { id: "same-id", role: "assistant", content: "完整回答" },
    ],
  }) });
  await s.handleSelectConversation("qa-history");
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].content, "完整回答");
  assert.equal(new Set(s.messages.map((message) => message.id)).size, s.messages.length);
});

test("历史恢复失败后退出加载状态并允许重试，不伪装成新会话", async () => {
  const s = workspace();
  s.fetch = async () => ({ ok: false });
  await s.handleSelectConversation("search-history");
  assert.equal(s.loadingConversation, null);
  assert.equal(s.conversationLoadError, "search-history");
  s.fetch = async () => ({
    ok: true,
    json: async () => ({
      conversation: { type: "search", pendingApproval: null },
      messages: [],
      searchResults: { items: [{ id: "patent-1" }] },
    }),
  });
  await s.handleSelectConversation("search-history");
  assert.equal(s.conversationLoadError, null);
  assert.equal(s.conversationId, "search-history");
  assert.equal(s.results[0].id, "patent-1");
});

test("问答与检索切换只保留最新结果，新建时清空", () => {
  const s = workspace();
  s.mode = "search";
  s.searchSnapshot = { result: { items: [{ id: "latest" }] } };
  s.switchChatMode("qa");
  assert.equal(s.searchSnapshot, null);
  s.switchChatMode("search");
  assert.equal(s.searchSnapshot.result.items[0].id, "latest");
  s.switchChatMode("search", true);
  assert.equal(s.searchSnapshot, null);
});

test("检索待确认时允许返回问答，保存待确认策略且不带入问答会话", () => {
  const s = workspace();
  const pending = { runId: "run", toolCallId: "tool", strategy: { keywords: ["电池散热"] } };
  s.mode = "search";
  s.conversationId = "search-id";
  s.approval = pending;
  s.chatSessions.current.qa = { conversationId: "qa-id", messages: [{ content: "已有问答" }], results: [] };
  s.switchChatMode("qa");
  assert.equal(s.mode, "qa");
  assert.equal(s.conversationId, "qa-id");
  assert.equal(s.messages[0].content, "已有问答");
  assert.equal(s.approval, null);
  assert.equal(s.chatSessions.current.search.approval, pending);
  s.switchChatMode("search");
  assert.equal(s.conversationId, "search-id");
  assert.equal(s.approval, pending);
});

test("从详情恢复待确认检索后可连续切换历史，其他会话不继承待确认条件", async () => {
  const s = workspace();
  const pending = { runId: "run", toolCallId: "tool", strategy: { keywords: ["电池散热"] } };
  s.loadingConversation = "search";
  s.fetch = async url => ({ ok: true, json: async () => ({
    conversation: url.endsWith("/search") ? { type: "search", pendingApproval: pending } : { type: "qa" },
    messages: [],
  }) });
  await s.handleSelectConversation("search");
  assert.equal(s.approval, pending);
  assert.equal(s.workspaceBusy, false);
  s.openReport("completed");
  assert.equal(s.selectedReportConversationId, "completed");
  await s.handleSelectConversation("qa");
  assert.equal(s.reportOpen, false);
  assert.equal(s.approval, null);
  assert.equal(s.conversationId, "qa");
  await s.handleSelectConversation("search");
  assert.equal(s.approval, pending);
});

test("执行任务或恢复历史时仍禁止切换，不覆盖流响应所属会话", () => {
  for (const blocked of [{ isLoading: true }, { searchActivity: "grouping" }, { loadingConversation: "search-id" }]) {
    const s = workspace();
    Object.assign(s, { mode: "search", conversationId: "search-id", ...blocked });
    s.switchChatMode("qa");
    assert.equal(s.mode, "search");
    assert.equal(s.conversationId, "search-id");
    assert.equal(Object.keys(s.chatSessions.current).length, 0);
  }
});

test("新建检索不会恢复已缓存的旧待确认策略", () => {
  const s = workspace();
  s.chatSessions.current.search = { approval: { runId: "old-run" }, messages: [], conversationId: "old-search", results: [] };
  s.switchChatMode("search", true);
  assert.equal(s.approval, null);
  assert.equal(s.conversationId, null);
});

test("旧多轮记录只恢复最新结果，不再提供历史轮次", async () => {
  const s = workspace();
  s.requestedConversationId = "search-history";
  const first = { items: [{ id: "first" }] },
    last = { items: [{ id: "last" }] };
  s.fetch = async () => ({
    ok: true,
    json: async () => ({
      conversation: { type: "search", pendingApproval: null },
      messages: [],
      searchResults: {
        ...last,
        history: [{ result: first }, { result: last }],
      },
    }),
  });
  await s.handleSelectConversation("search-history");
  assert.equal(s.searchSnapshot.result.items[0].id, "last");
  assert.equal(s.searchSnapshot.result.history, undefined);
});
