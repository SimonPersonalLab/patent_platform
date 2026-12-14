require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { z } = require("zod");

function loadRoute(restart) {
  const task = {
    id: "report", status: "awaiting_approval", currentStage: "classification-review",
    workflowRunId: "original-run", state: { classifications: [{ patent: { id: "D1" } }] },
    pendingApproval: { kind: "classification-review", data: ["original-result"] }, errorMessage: null,
  };
  const updates = [];
  const modules = {
    zod: { z },
    "@/modules/patents/server/services/uploaded-patent/service": { uploadedPatentReferenceSchema: z.any() },
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/report/contracts": { reportWorkflowContextSchema: z.any() },
    "@/modules/report/server/reference-selection": { prepareReferenceReanalysis: (state, uploads) => ({ ...state, uploadedReferences: uploads }) },
    "@/modules/report/server/runtime": { restartReportWorkflow: restart },
    "@/modules/report/server/task-service": {
      getReportTask: async () => task,
      claimReportApproval: async () => ({ ...task, status: "active", pendingApproval: null }),
      updateReportTask: async (...args) => { updates.push(args); },
    },
  };
  const source = fs.readFileSync("app/api/agent/reports/[id]/references/analyze/route.ts", "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, require: (name) => {
    assert.ok(modules[name], `unexpected module: ${name}`);
    return modules[name];
  }, Response, console: { error() {} } };
  vm.runInNewContext(compiled, context);
  return { post: () => context.exports.POST(new Request("http://localhost/references/analyze", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uploadedReferences: [{ id: "U1" }] }),
  }), { params: Promise.resolve({ id: "report" }) }), task, updates };
}

for (const mode of ["failed", "throw"]) {
  test(`补充分析${mode === "failed" ? "返回失败" : "抛出异常"}时恢复原结果及原工作流编号`, async () => {
    const harness = loadRoute(async () => {
      if (mode === "throw") throw new Error("model unavailable");
      return { status: "failed", errorMessage: "model unavailable" };
    });
    const response = await harness.post();
    assert.equal(response.status, 500);
    assert.equal(harness.updates.length, 1);
    const [resourceId, id, patch] = harness.updates[0];
    assert.equal(resourceId, "owner");
    assert.equal(id, "report");
    assert.equal(patch.state, harness.task.state);
    assert.equal(patch.pendingApproval, harness.task.pendingApproval);
    assert.equal(patch.workflowRunId, "original-run");
    assert.equal(patch.status, "awaiting_approval");
  });
}

test("补充分析成功返回新结果，不恢复旧任务", async () => {
  const report = { status: "awaiting_approval", pendingApproval: { kind: "classification-review", data: ["D1", "U1"] } };
  const harness = loadRoute(async () => report);
  const response = await harness.post();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).report, report);
  assert.equal(harness.updates.length, 0);
});
