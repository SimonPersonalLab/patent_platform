require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, dependencies, globals = {}) {
  const context = {
    exports: {},
    Response,
    console: { error() {} },
    ...globals,
    require(name) {
      if (name.startsWith("node:")) return require(name);
      if (name === "@/infrastructure/ai/runtime-config") return require("../../src/infrastructure/ai/runtime-config.ts");
      if (name === "@/infrastructure/operations/cancellation") return require(name);
      if (name === "@/infrastructure/ai/preparation-checkpoint") return { withPreparationCheckpointScope: (_scope, action) => action() };
      if (name === "@/infrastructure/observability/process-trace") return { withProcessTrace: (_name, action) => action(), recordProcessError() {}, recordProcessSnapshot() {} };
      if (name === "../domain/evaluation-confirmation") return require("../../src/modules/report/domain/evaluation-confirmation.ts");
      assert.ok(name in dependencies, `unexpected dependency: ${name}`);
      return dependencies[name];
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    context,
  );
  return context.exports;
}

const task = {
  id: "task",
  resourceId: "owner",
  workflowRunId: "run",
  operationId: "operation",
  status: "active",
  currentStage: "strategy",
  state: { reportId: "task", status: "active" },
};

function runtimeHarness() {
  const callbacks = [],
    cancellations = [],
    updates = [],
    intervals = new Map(),
    executions = [],
    renewals = [];
  let timer = 0;
  const state = {
    result: {
      status: "suspended",
      suspendPayload: { kind: "strategy", data: {} },
    },
    ownsLease: true,
    renew: async () => state.ownsLease,
  };
  const run = {
    start: async (input) => {
      executions.push({ kind: "start", input });
      if (state.error) throw state.error;
      return state.result;
    },
    resume: async (input) => {
      executions.push({ kind: "resume", input });
      if (state.error) throw state.error;
      return state.resumeResult || state.result;
    },
  };
  const runtime = load(
    "src/modules/report/server/runtime.ts",
    {
      "next/server": { after: (fn) => callbacks.push(fn) },
      "./classification-progress": { withClassificationProgress: (_handler, action) => action() },
      "@/modules/patent-search/server/services/retrieval-plan/service": {},
      "@/modules/patent-search/domain/formula-builder": {},
      "@/modules/patent-search/domain/formula-simplifier": require("../../src/modules/patent-search/domain/formula-simplifier.ts"),
      "../../patent-search/contracts/agent": { searchStrategyFieldsSchema: { parse: value => value }, searchStrategySchema: { parse: value => value } },
      "../../../bootstrap/mastra": {
        mastra: { getWorkflow: () => ({ createRun: async () => run }) },
      },
      "../contracts": {
        reportWorkflowContextSchema: {
          parse: (value) => value,
          safeParse: (value) => ({ success: !!value?.reportId, data: value }),
        },
        reportSuspendPayloadSchema: {
          safeParse: (value) => ({ success: !!value?.kind, data: value }),
        },
      },
      "./task-service": {
        createReportTask: async (owner, conversation, reportOnly) => {
          assert.deepEqual([owner, conversation, reportOnly], ["owner", "same-history", true]);
          return task;
        },
        updateReportTask: async (owner, id, patch, operationId) => {
          if (operationId && !state.ownsLease) return null;
          updates.push({ owner, id, patch, operationId });
          return { ...task, ...patch };
        },
        restartReportTask: async (owner, id, context, expected) => {
          assert.equal(expected, task);
          return {
            ...task,
            state: context,
            workflowRunId: "new-run",
            operationId: "new-operation",
          };
        },
        renewReportLease: async (...args) => {
          renewals.push(args);
          return state.renew();
        },
        cancelReportExecution: async (...args) => {
          cancellations.push(args);
          state.ownsLease = false;
        },
      },
    },
    {
      setInterval(fn, milliseconds) {
        assert.equal(milliseconds, 30_000);
        intervals.set(++timer, fn);
        return timer;
      },
      clearInterval(id) {
        intervals.delete(id);
      },
    },
  );
  return {
    runtime,
    callbacks,
    cancellations,
    updates,
    intervals,
    executions,
    renewals,
    state,
  };
}

test("报告取消会清理后台续租并保留审批快照，晚到结果不再提交", async () => {
  const { cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");
  const h = runtimeHarness();
  const operationId = crypto.randomUUID();
  const pending = { ...task, operationId };
  const previous = { ...task, status: "awaiting_approval", pendingApproval: {kind:"strategy",data:{}} };
  let finish;
  h.state.result = new Promise(resolve => { finish=resolve; });
  await h.runtime.resumeReportWorkflow({task:pending,resourceId:"owner",step:"confirm-report-strategy",resumeData:{decision:"approve"},restoreOnCancel:previous});
  const background=h.callbacks[0]();
  while (!h.executions.length) await new Promise(resolve=>setImmediate(resolve));
  await cancelOperation("owner",operationId);await background;
  assert.equal(h.cancellations.length,1);
  assert.equal(h.cancellations[0][2],operationId);
  assert.equal(h.cancellations[0][3],previous);
  assert.equal(h.intervals.size,0);
  finish({status:"success",result:{reportId:"task",status:"completed"}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.updates.length,0);
});

test("已有检索条件直接检索并停在选篇阶段，不调用自动生成策略", async () => {
  const h = runtimeHarness();
  const manualSearch = { topic: "电池", formula: '"电池"', applicant: "示例公司" };
  await h.runtime.startReportWorkflow({ task, resourceId: "owner", disclosure: {}, manualSearch });
  await h.callbacks[0]();
  const input = h.executions[0].input.inputData;
  assert.equal(input.manualSearch, manualSearch);
  assert.equal(input.returnTo, "document-selection");
  assert.equal(input.generatedFormula, manualSearch.formula);
  assert.equal(input.strategy, undefined);
});

test("关键词生成检索式停在编辑页，不跳过确认直接检索", async () => {
  const h = runtimeHarness();
  const manualSearch = { topic: "电池", formula: '(("电池"))' };
  const keywordPlan = { features: [{ id: "F1", text: "电池" }] };
  await h.runtime.startReportWorkflow({ task, resourceId: "owner", disclosure: {}, manualSearch, keywordPlan });
  await h.callbacks[0]();
  const input = h.executions[0].input.inputData;
  assert.equal(input.keywordPlan, keywordPlan);
  assert.equal(input.returnTo, undefined);
  assert.equal(input.retrievalPlan, undefined);
  assert.equal(input.generatedFormula, manualSearch.formula);
});

test("新报告的逐特征检索计划完整传入工作流，所有检索式保留供导出", async () => {
  const h = runtimeHarness();
  const initialRetrievalPlan = { mode: "feature-semantic", features: [{ id: "F1" }, { id: "F2" }], routes: [{ id: "feature-F1", formula: 'TIAB="液冷板"' }, { id: "feature-F2", formula: 'TIAB="温度传感器"' }] };
  await h.runtime.startReportWorkflow({ task, resourceId: "owner", disclosure: { inventionName: "电池包" }, initialRetrievalPlan,
    initialStrategy: { keywords: ["液冷板", "温度传感器"], ipcCodes: [], keywordGroups: [], rationale: "逐特征检索" } });
  await h.callbacks[0]();
  const input = h.executions[0].input.inputData;
  assert.equal(input.retrievalPlan, initialRetrievalPlan);
  assert.equal(input.generatedFormula, '(TIAB="液冷板") OR (TIAB="温度传感器")');
});
test("报告初始合并式自动提取共同条件，原始路线完整保留", async () => {
  const h = runtimeHarness();
  const routes = ['TI="电池" AND CL="液冷"', 'TI="电池" AND DESC="风冷"'].map(formula => ({ formula }));
  const before = structuredClone(routes);
  await h.runtime.startReportWorkflow({ task, resourceId: "owner", disclosure: { inventionName: "电池包" },
    initialRetrievalPlan: { mode: "feature-semantic", routes },
    initialStrategy: { keywords: ["电池", "液冷", "风冷"], ipcCodes: [], keywordGroups: [], rationale: "逐特征检索" } });
  await h.callbacks[0]();
  const input = h.executions[0].input.inputData;
  assert.equal(input.generatedFormula, 'TI="电池" AND (CL="液冷" OR DESC="风冷")');
  assert.deepEqual(input.retrievalPlan.routes, before);
});
test("报告取消后重试使用新工作流恢复原审批点，避免复用仍在运行的旧run",async()=>{
  const h=runtimeHarness();
  const previous={...task,status:"awaiting_approval",pendingApproval:{kind:"strategy",data:{}},errorMessage:"本次处理已取消，已有内容保留。"};
  h.state.resumeResult={status:"suspended",suspendPayload:{kind:"document-selection",data:{items:[]}}};
  await h.runtime.resumeReportWorkflow({task,resourceId:"owner",step:"confirm-report-strategy",resumeData:{decision:"approve",data:{generatedFormula:"TIAB=电池"}},restoreOnCancel:previous});
  await h.callbacks[0]();
  assert.deepEqual(h.executions.map(x=>x.kind),["start","resume"]);
  assert.equal(h.executions[0].input.inputData.returnTo,"strategy");
  assert.notEqual(h.updates[0].patch.workflowRunId,task.workflowRunId);
  assert.equal(h.updates.at(-1).patch.pendingApproval.kind,"document-selection");
});

for (const action of ["start", "resume", "restart"]) {
  test(`报告 ${action} 立即返回 active，响应后执行并持久化人工确认，清理续租定时器`, async () => {
    const h = runtimeHarness();
    const report =
      action === "start"
        ? await h.runtime.startReportWorkflow({
            task,
            resourceId: "owner",
            disclosure: {},
          })
        : action === "resume"
          ? await h.runtime.resumeReportWorkflow({
              task,
              resourceId: "owner",
              step: "confirm-report-strategy",
              resumeData: { decision: "approve" },
            })
          : await h.runtime.restartReportWorkflow({
              task,
              resourceId: "owner",
              state: task.state,
            });
    assert.equal(report.status, "active");
    assert.equal(h.executions.length, 0, "HTTP 返回前不执行模型工作流");
    assert.equal(h.callbacks.length, 1);
    await h.callbacks[0]();
    assert.equal(h.executions.length, 1);
    assert.equal(
      h.executions[0].kind,
      action === "resume" ? "resume" : "start",
    );
    assert.equal(h.updates.at(-1).patch.status, "awaiting_approval");
    assert.equal(h.updates.at(-1).operationId, report.operationId);
    assert.equal(h.renewals[0][2], report.operationId);
    assert.equal(h.intervals.size, 0);
  });
}

test("长报告定期续租，上一轮续租未结束时不重叠，完成后停止续租", async () => {
  const h = runtimeHarness();
  let finish, renew;
  h.state.result = new Promise((resolve) => {
    finish = resolve;
  });
  await h.runtime.resumeReportWorkflow({
    task,
    resourceId: "owner",
    step: "step",
    resumeData: {},
  });
  const running = h.callbacks[0]();
  await new Promise(setImmediate);
  h.state.renew = () =>
    new Promise((resolve) => {
      renew = resolve;
    });
  const tick = [...h.intervals.values()][0];
  tick();
  tick();
  assert.equal(h.renewals.length, 2, "启动续租一次，定时续租一次");
  renew(true);
  await new Promise(setImmediate);
  finish({ status: "success", result: { ...task.state, status: "completed" } });
  await running;
  assert.equal(h.updates.at(-1).patch.status, "completed");
  assert.equal(h.intervals.size, 0);
});

for (const mode of ["throw", "failed", "invalid-suspension"]) {
  test(`后台 ${mode} 会记录失败并清理定时器`, async () => {
    const h = runtimeHarness();
    if (mode === "throw") h.state.error = new Error("模型不可用");
    else
      h.state.result =
        mode === "failed"
          ? { status: "failed", error: "模型不可用" }
          : { status: "suspended" };
    await h.runtime.resumeReportWorkflow({
      task,
      resourceId: "owner",
      step: "step",
      resumeData: {},
    });
    await h.callbacks[0]();
    assert.equal(h.updates.at(-1).patch.status, "failed");
    assert.equal(h.updates.at(-1).operationId, task.operationId);
    assert.ok(h.updates.at(-1).patch.errorMessage);
    assert.equal(h.intervals.size, 0);
  });
}

test("排队期间租约丢失时不启动旧工作流，不覆盖新任务", async () => {
  const h = runtimeHarness();
  h.state.ownsLease = false;
  await h.runtime.resumeReportWorkflow({
    task,
    resourceId: "owner",
    step: "step",
    resumeData: {},
  });
  await h.callbacks[0]();
  assert.equal(h.executions.length, 0);
  assert.equal(h.updates.length, 0);
  assert.equal(h.intervals.size, 0);
});

test("补充文献的后台分析失败后恢复原报告与工作流编号", async () => {
  const h = runtimeHarness();
  h.state.result = { status: "failed", error: "model unavailable" };
  const previous = {
    ...task,
    status: "awaiting_approval",
    pendingApproval: { kind: "classification-review" },
  };
  await h.runtime.restartReportWorkflow({
    task,
    resourceId: "owner",
    state: task.state,
    restoreOnFailure: previous,
  });
  await h.callbacks[0]();
  const update = h.updates.at(-1);
  assert.equal(update.operationId, "new-operation");
  assert.equal(update.patch.status, previous.status);
  assert.equal(update.patch.workflowRunId, previous.workflowRunId);
  assert.equal(update.patch.state, previous.state);
  assert.equal(update.patch.pendingApproval, previous.pendingApproval);
});

test("任务 SQL 同时覆盖旧表迁移、两种查询回收、领取租约及过期写入隔离", async () => {
  const queries = [];
  const db = Object.fromEntries(
    ["none", "one", "oneOrNone"].map((method) => [
      method,
      async (sql, values) => {
        queries.push({ method, sql, values });
        return { id: "task", created_at: new Date(), updated_at: new Date() };
      },
    ]),
  );
  const service = load("src/modules/report/server/task-service.ts", {
    "node:crypto": require("node:crypto"),
    "../../../infrastructure/database/mastra-store": {
      ensureMastraStore: async () => {},
      mastraStore: { db },
    },
  });
  await service.createReportTask("owner", "conversation");
  assert.match(
    queries[0].sql,
    /ALTER TABLE[\s\S]*ADD COLUMN IF NOT EXISTS operation_id UUID,[\s\S]*ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ/,
  );
  assert.match(queries[1].sql, /operation_id, lease_until/);
  assert.match(queries[1].sql, /INTERVAL '4 minutes'/);
  for (const read of [
    () => service.getReportTask("owner", "task"),
    () => service.getReportTaskByConversation("owner", "conversation"),
  ]) {
    const before = queries.length;
    await read();
    const recovery = queries[before];
    assert.match(recovery.sql, /status = 'active'/);
    assert.match(
      recovery.sql,
      /COALESCE\(lease_until, updated_at \+ INTERVAL '4 minutes'\) < NOW\(\)/,
    );
    assert.equal(recovery.values[0], "owner");
    assert.match(queries[before + 1].sql, /SELECT \*/);
  }
  await service.claimReportApproval("owner", "task", "strategy");
  assert.match(queries.at(-1).sql, /status = 'awaiting_approval'/);
  assert.match(
    queries.at(-1).sql,
    /lease_until = NOW\(\) \+ INTERVAL '4 minutes'/,
  );
  assert.ok(queries.at(-1).values[3]);
  await service.renewReportLease("owner", "task", "old-operation");
  assert.match(queries.at(-1).sql, /operation_id = \$3/);
  assert.match(queries.at(-1).sql, /lease_until >= NOW\(\)/);
  await service.updateReportTask(
    "owner",
    "task",
    { status: "failed", currentStage: "failed" },
    "old-operation",
  );
  assert.match(
    queries.at(-1).sql,
    /operation_id = \$11 AND status = 'active' AND lease_until >= NOW\(\)/,
  );
  assert.match(
    queries.at(-1).sql,
    /lease_until = CASE WHEN \$3 = 'active'[\s\S]*ELSE NULL END/,
  );
  assert.equal(queries.at(-1).values[10], "old-operation");
});

test("重新评估复用已完成报告的材料，独立创建任务且只提交指定步骤", async () => {
  const h = runtimeHarness();
  const old = Object.freeze({ ...task, conversationId: "same-history", id: "original", status: "completed" });
  h.state.result = { status: "suspended", suspendPayload: { kind: "evaluation-input", data: {} } };
  h.state.resumeResult = { status: "suspended", suspendPayload: { kind: "final-report", data: {} } };
  const data = { evaluationConfirmation: { proposalName: "修改后提案" } };
  const active = await h.runtime.runFromReportSnapshot(old, "owner",
    { reportId: old.id, status: "completed", returnTo: "evaluation-input", classifications: [] },
    { step: "collect-report-evaluation-input", data });
  assert.notEqual(active.id, old.id);
  await h.callbacks[0]();
  assert.deepEqual(h.executions.map(event => event.kind), ["start", "resume"]);
  assert.equal(h.executions[0].input.inputData.reportId, active.id);
  assert.equal(h.executions[1].input.resumeData.data, data);
  assert.ok(h.updates.every(update => update.id === active.id));
  assert.equal(h.updates.at(-1).patch.pendingApproval.kind, "final-report");
});
