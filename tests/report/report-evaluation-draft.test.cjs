require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm"),
  ts = require("typescript");
const { z } = require("zod");
const domain = require("../../src/modules/report/domain/evaluation-confirmation.ts");
const { buildAuthorizationBasis, buildScopedAuthorizationBasis } = require("../../src/modules/report/domain/authorization-basis.ts");
const { applyTargetCategoryEdits, targetCategoryEditsSchema } = require("../../src/modules/report/domain/manual-target-categories.ts");
const {
  createEvaluationDraftSaver,
} = require("../../src/modules/report/client/evaluation-draft-saver.ts");
const draft = {
  proposalName: "已填提案",
  isUsedOnProduct: false,
  isStandardEssentialPatent: null,
};
const confirmed = {
  proposalName: "原提案",
  isUsedOnProduct: true,
  isStandardEssentialPatent: false,
};
function code(file) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}
function find(node, check) {
  return check(node) ? node : ts.forEachChild(node, (c) => find(c, check));
}
function evaluate(text, context) {
  context.exports ||= {};
  vm.runInNewContext(
    ts.transpileModule(text, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
}

test("历史恢复优先已保存草稿，保留false、null和主动清空的名称；旧确认记录兼容", () => {
  assert.deepEqual(
    domain.restoreReportEvaluationDraft({
      evaluationDraft: draft,
      evaluationConfirmation: confirmed,
      disclosure: { inventionName: "交底书" },
    }),
    draft,
  );
  assert.deepEqual(
    domain.restoreReportEvaluationDraft({ evaluationConfirmation: confirmed }),
    confirmed,
  );
  assert.deepEqual(
    domain.restoreReportEvaluationDraft(
      { evaluationConfirmation: confirmed },
      { evaluationDraft: { ...draft, proposalName: "" } },
    ),
    { ...draft, proposalName: "" },
  );
  assert.deepEqual(
    domain.restoreReportEvaluationDraft({
      disclosure: { inventionName: "交底书" },
    }),
    {
      proposalName: "交底书",
      isUsedOnProduct: null,
      isStandardEssentialPatent: null,
    },
  );
  assert.equal(
    domain.reportEvaluationFactsSchema.safeParse(draft).success,
    false,
    "草稿不冒充已确认事实",
  );
});

test("返回分析和策略仍保留评估输入及草稿，仅清除需要重新计算的结果", () => {
  const file = code("app/api/agent/reports/[id]/back/route.ts");
  const fn = find(
    file,
    (n) => ts.isFunctionDeclaration(n) && n.name?.text === "rewind",
  );
  const context = {};
  evaluate(`${fn.getText(file)}; globalThis.rewindState = rewind`, context);
  const state = {
    evaluationDraft: draft,
    evaluationConfirmation: confirmed,
    authorizationBasis: ["basis"],
    enforceabilityAssessment: { value: "高" },
    evaluation: {},
    conclusion: "旧结论",
  };
  for (const target of [
    "classification-review",
    "strategy",
    "evaluation-input",
  ]) {
    const next = context.rewindState(state, target);
    assert.equal(next.evaluationDraft, draft);
    assert.equal(next.evaluationConfirmation, confirmed);
    assert.ok(!("evaluation" in next));
    assert.ok(!("conclusion" in next));
    if (target === "classification-review")
      assert.equal(next.authorizationBasis, state.authorizationBasis);
  }
});

test("返回上一步随请求保存尚未等到自动保存的最新草稿，重新打开时仍可恢复", async () => {
  const source = fs.readFileSync(
    "app/api/agent/reports/[id]/back/route.ts",
    "utf8",
  );
  let saved;
  const task = {
    id: "r",
    status: "awaiting_approval",
    pendingApproval: { kind: "evaluation-input" },
    state: { evaluationConfirmation: confirmed },
  };
  const modules = {
    zod: { z },
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "owner",
    },
    "@/modules/report/domain/evaluation-confirmation": domain,
    "@/modules/report/contracts": {
      reportWorkflowContextSchema: { parse: (s) => s },
    },
    "@/modules/report/server/task-service": { getReportTask: async () => task },
    "@/modules/report/server/runtime": {
      restartReportWorkflow: async ({ state }) => {
        saved = state;
        return { state };
      },
    },
  };
  const context = {
    exports: {},
    require: (name) => modules[name],
    Response,
    console,
  };
  evaluate(source, context);
  const response = await context.exports.POST(
    {
      json: async () => ({ kind: "evaluation-input", evaluationDraft: draft }),
    },
    { params: Promise.resolve({ id: "r" }) },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(saved.evaluationDraft, draft);
  assert.deepEqual(
    domain.restoreReportEvaluationDraft(JSON.parse(JSON.stringify(saved))),
    draft,
  );
});

test("自动保存写入报告state、暂停快照及版本表，带所有者、过期和并发保护", async () => {
  const file = code("src/modules/report/server/task-service.ts");
  const fn = find(
    file,
    (n) =>
      ts.isFunctionDeclaration(n) &&
      n.name?.text === "savePendingEvaluationDraft",
  );
  const calls = [];
  const context = {
    reportEvaluationDraftSchema: domain.reportEvaluationDraftSchema,
    ensureTables: async () => {},
    toRecord: (row) => row,
    mastraStore: {
      db: {
        oneOrNone: async (sql, args) => {
          calls.push({ sql, args });
          return { saved: true };
        },
      },
    },
  };
  evaluate(
    `${fn.getText(file)}; globalThis.saveDraft = savePendingEvaluationDraft`,
    context,
  );
  const task = {
    id: "r",
    status: "awaiting_approval",
    state: { evaluationConfirmation: confirmed, authorizationBasis: [] },
    pendingApproval: {
      kind: "evaluation-input",
      data: { authorizationBasis: [] },
    },
  };
  await context.saveDraft("owner", task, draft);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], "owner");
  assert.match(calls[0].sql, /report_versions/);
  assert.match(calls[0].sql, /expires_at >= NOW/);
  assert.match(calls[0].sql, /IS NOT DISTINCT/);
  assert.deepEqual(JSON.parse(calls[0].args[4]).evaluationDraft, draft);
  assert.deepEqual(JSON.parse(calls[0].args[5]).data.evaluationDraft, draft);
  assert.deepEqual(
    JSON.parse(calls[0].args[4]).evaluationConfirmation,
    confirmed,
  );
  assert.equal(task.state.evaluationDraft, undefined);
  assert.equal(
    await context.saveDraft("owner", { ...task, status: "active" }, draft),
    null,
  );
  assert.equal(calls.length, 1);
});

test("草稿API支持未填完，拒绝跨用户报告、过期或阶段变化，不接收伪造维权性", async () => {
  let task = { id: "r" },
    saved,
    result = { id: "r" };
  const modules = {
    zod: { z },
    "@/modules/report/domain/evaluation-confirmation": domain,
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "owner",
    },
    "@/modules/report/server/task-service": {
      getReportTask: async (owner) => {
        assert.equal(owner, "owner");
        return task;
      },
      savePendingEvaluationDraft: async (owner, _task, value) => {
        saved = { owner, value };
        return result;
      },
    },
  };
  const context = {
    exports: {},
    require: (name) => modules[name],
    Response,
    console,
  };
  evaluate(
    fs.readFileSync(
      "app/api/agent/reports/[id]/evaluation-draft/route.ts",
      "utf8",
    ),
    context,
  );
  const patch = (data) =>
    context.exports.PATCH(
      { json: async () => data },
      { params: Promise.resolve({ id: "r" }) },
    );
  assert.equal((await patch({ ...draft, enforceability: "高" })).status, 200);
  assert.equal(saved.value.enforceability, undefined);
  task = null;
  assert.equal((await patch(draft)).status, 404);
  task = { id: "r" };
  result = null;
  assert.equal((await patch(draft)).status, 409);
  assert.equal(
    (await patch({ ...draft, isUsedOnProduct: "false" })).status,
    400,
  );
});

test("连续输入的异步保存串行且跳过旧草稿，失败不阻断后续保存", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve)),
    writes = [],
    statuses = [];
  const save = createEvaluationDraftSaver(
    async (id, value) => {
      writes.push([id, value]);
      if (writes.length === 1) await gate;
      if (value.proposalName === "失败") throw new Error("offline");
    },
    (id, value) => statuses.push([id, value]),
  );
  const first = save("r", { ...draft, proposalName: "旧输入" });
  await Promise.resolve();
  const middle = save("r", { ...draft, proposalName: "中间输入" });
  const latest = save("r", draft);
  release();
  await Promise.all([first, middle, latest]);
  assert.deepEqual(
    writes.map((w) => w[1].proposalName),
    ["旧输入", "已填提案"],
  );
  await save("r", { ...draft, proposalName: "失败" });
  assert.deepEqual(statuses.at(-1), ["r", "error"]);
  await save("other", draft);
  assert.deepEqual(writes.at(-1), ["other", draft]);
  assert.deepEqual(statuses.at(-1), ["other", "saved"]);
});

test("重新打开历史会话前先等草稿保存，失败时保留当前表单不跳转", async () => {
  const file = code("src/modules/report/components/report-workspace.tsx");
  const fn = find(
    file,
    (n) =>
      ts.isVariableDeclaration(n) &&
      n.name.getText(file) === "selectConversation",
  ).initializer;
  let finish;
  const gate = new Promise((resolve) => (finish = resolve)),
    events = [];
  const context = {
    analysis: { id: "r", pendingApproval: { kind: "evaluation-input" } },
    workspaceSave: { flush: async () => true },
    evaluation: draft,
    encodeURIComponent,
    evaluationDraftSave: {
      save: (value) => {
        events.push("save");
        assert.equal(value, draft);
      },
      flush: () => gate,
    },
    operation: {
      begin() {},
      finish() {},
      request: async () => {
        events.push("read");
        return {
          ok: true,
          json: async () => ({ report: { state: { evaluationDraft: draft } } }),
        };
      },
    },
    setBusy() {},
    setError(value) {
      context.error = value;
    },
    clearToolDrafts() { events.push("reset"); },
    setActiveConversationId() {},
    setReport(value) {
      context.loaded = value;
    },
    isOperationAbort: () => false,
  };
  evaluate(`globalThis.open = ${fn.getText(file)}`, context);
  const waiting = context.open("history");
  assert.deepEqual(events, ["save"]);
  finish(true);
  await waiting;
  assert.deepEqual(events, ["save", "read", "reset"]);
  assert.deepEqual(context.loaded.state.evaluationDraft, draft);
  context.evaluationDraftSave.flush = async () => false;
  events.length = 0;
  await context.open("other");
  assert.deepEqual(events, ["save"]);
  assert.match(context.error, /草稿未保存/);
});

test("文献分析未改变时保留评估依据，变化后重算依据但保留用户输入", async () => {
  const file = code("src/modules/report/server/workflows/report-workflow.ts");
  const declaration = find(
    file,
    (n) =>
      ts.isVariableDeclaration(n) &&
      n.name.getText(file) === "reviewClassificationsStep",
  );
  const execute = declaration.initializer.arguments[0].properties.find(
    (p) => p.name?.getText(file) === "execute",
  ).initializer;
  const context = {
    passedReturnTarget: () => false,
    z,
    classifiedReportPatentSchema: z.any(),
    asRecord: (value) => value || {},
    applyTargetCategoryEdits,
    targetCategoryEditsSchema,
  };
  evaluate(`globalThis.run = ${execute.getText(file)}`, context);
  const kept = { patent: { id: "1" }, classification: { category: "A" } },
    excluded = { patent: { id: "2" }, classification: { category: "EXCLUDE" } };
  const state = {
    classifications: [kept, excluded],
    authorizationBasis: ["basis"],
    evaluationDraft: draft,
    evaluationConfirmation: confirmed,
  };
  const next = await context.run({
    inputData: state,
    resumeData: { decision: "approve", data: { classifications: [kept] } },
  });
  assert.equal(next.authorizationBasis, state.authorizationBasis);
  assert.equal(next.evaluationDraft, draft);
  const changed = await context.run({
    inputData: state,
    resumeData: {
      decision: "approve",
      data: {
        classifications: [{ ...kept, classification: { category: "X" } }],
      },
    },
  });
  assert.equal(changed.authorizationBasis, undefined);
  assert.equal(changed.evaluationConfirmation, confirmed);
});

test("旧报告恢复评估时，用逐方案下拉框保存的X替换缓存中的待复核依据", async () => {
  const file = code("src/modules/report/server/workflows/report-workflow.ts");
  const context = {
    passedReturnTarget: () => false,
    asRecord: value => value || {},
    reportEvaluationFactsSchema: domain.reportEvaluationFactsSchema,
    buildConfirmedReportEvaluation: domain.buildConfirmedReportEvaluation,
    buildAuthorizationBasis,
    buildScopedAuthorizationBasis,
    assessReportEnforceability: async () => ({ status: "ASSESSED", value: "高", reason: "车载结构" }),
  };
  for (const name of ["collectEvaluationInputStep", "evaluateProposalStep"]) {
    const step = find(file, node => ts.isVariableDeclaration(node) && node.name.getText(file) === name);
    const execute = step.initializer.arguments[0].properties.find(property => property.name?.getText(file) === "execute").initializer;
    evaluate(`globalThis.${name} = ${execute.getText(file)}`, context);
  }
  const classification = { category: "REVIEW_REQUIRED" };
  const oldBasis = [{ name: "旧结果", hasXDocument: false, requiresHumanReview: true }];
  const state = {
    disclosure: { inventionName: "液冷箱体" },
    authorizationBasis: oldBasis,
    classifications: [{ patent: { id: "D1" }, classification }],
    agentTargetClassifications: { method: "ABC", pendingParts: [], outputs: [
      { targetId: "T1", label: "液冷箱体", partial: false, results: [
        { documentId: "D1", classification: { category: "X", decisionAudit: { verificationReason: "确认A类" } } },
      ] },
    ] },
  };
  const pending = await context.collectEvaluationInputStep({ inputData: state, suspend: async payload => payload });
  assert.equal(pending.data.authorizationBasis[0].hasXDocument, true);
  const approved = await context.collectEvaluationInputStep({
    inputData: state, resumeData: { decision: "approve", data: { evaluationConfirmation: confirmed } },
  });
  const evaluated = await context.evaluateProposalStep({ inputData: approved });
  assert.equal(evaluated.evaluation.authorizationProspect, "无");
  assert.equal(evaluated.evaluation.proposalGrade, "不通过");
  assert.equal(state.authorizationBasis, oldBasis);
});
