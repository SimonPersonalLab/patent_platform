require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function source(path) {
  return ts.createSourceFile(path, fs.readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}
function find(root, predicate) {
  if (predicate(root)) return root;
  return ts.forEachChild(root, (child) => find(child, predicate));
}
function evaluate(code, context) {
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
}

test("证据或组合未完成时可直接重试，业务分歧仍由人工复核", () => {
  const { hasRetryableAnalyses } = require("../../src/modules/report/domain/classification-display.ts");
  const row = (flag, category = "REVIEW_REQUIRED") => ({ classification: { category, riskFlags: [flag] } });
  for (const [flag, expected] of [
    ["CLASSIFICATION_INCOMPLETE", true],
    ["COMBINATION_ANALYSIS_INCOMPLETE", true],
    ["HARD_CONDITIONS_NOT_MET", false],
    ["THREE_AGENT_RELATION_NOT_CONFIRMED", false],
  ]) {
    assert.equal(hasRetryableAnalyses([row(flag)], []), expected);
    assert.equal(hasRetryableAnalyses([], [row(flag)]), expected);
  }
  const incomplete = row("CLASSIFICATION_INCOMPLETE");
  const manual = row("HARD_CONDITIONS_NOT_MET");
  assert.equal(hasRetryableAnalyses([incomplete], [manual]), false);
  assert.equal(hasRetryableAnalyses([incomplete], [manual], true), true);
  assert.equal(hasRetryableAnalyses([row("CLASSIFICATION_INCOMPLETE", "A")], []), false);
});

test("逐篇进度归入生成报告步骤，处理标题显示真实计数", () => {
  const file = source("src/modules/report/components/report-workspace.tsx");
  const initializer = name => find(file, node => ts.isVariableDeclaration(node) && node.name.getText(file) === name).initializer.getText(file);
  for (const phase of ["evidence", "combination", "decide", "verify"]) {
    const context = { report: { status: "active", currentStage: `classification:${phase}:3:10:1` }, pending: null };
    const stage = vm.runInNewContext(initializer("stage"), context);
    assert.equal(stage, "classify-report-documents");
    assert.equal(vm.runInNewContext(initializer("currentStep"), { ...context, stage }), 2);
    assert.equal(vm.runInNewContext(initializer("analysisInProgress"), { ...context, stage }), true);
    const formatter = {};
    evaluate(`globalThis.format = ${initializer("stageName")};`, formatter);
    const name = formatter.format(context.report.currentStage);
    assert.match(name, /3\/10/); assert.match(name, /1 篇未完成/);
  }
});

test("返回策略步骤保留关键词、IPC、检索式、说明和检索计划，仅清除下游结果", () => {
  const file = source("app/api/agent/reports/[id]/back/route.ts");
  const fn = find(file, (node) => ts.isFunctionDeclaration(node) && node.name?.text === "rewind");
  const context = {};
  evaluate(`${fn.getText(file)}; globalThis.rewindState = rewind;`, context);
  const state = { strategy: { keywords: ["电机"], ipcCodes: ["H02K"] }, generatedFormula: '(H02K) AND ("电机")', ipcDescriptions: { H02K: "电机" }, retrievalPlan: { features: [] }, searchResult: {}, retrievalRounds: [], classifications: [], conclusion: "旧结论" };
  const result = context.rewindState(state, "strategy");
  for (const key of ["strategy", "generatedFormula", "ipcDescriptions", "retrievalPlan"]) assert.equal(result[key], state[key]);
  for (const key of ["searchResult", "retrievalRounds", "classifications", "conclusion"]) assert.equal(key in result, false);
  assert.equal(result.returnTo, "strategy");
  assert.equal("searchResult" in state, true);
  const selection = context.rewindState({ ...state, selectedPatentIds: ["D2"], candidateScreening: [], agentTargetClassifications: {}, previousClassifications: [] }, "document-selection");
  assert.deepEqual(selection.selectedPatentIds, ["D2"]);
  assert.equal(selection.searchResult, state.searchResult);
  assert.equal(selection.returnTo, "document-selection");
  for (const key of ["agentTargetClassifications", "previousClassifications", "classifications", "conclusion"]) assert.equal(key in selection, false);
});

test("关键词编辑和检索式预览共用按原检索式任务隔离的编辑区，切到检索结果不重置", () => {
  const file = source("src/modules/report/components/report-workspace.tsx");
  const editor = find(file, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "Card" &&
    find(node, child => ts.isJsxSelfClosingElement(child) && child.tagName.getText(file) === "SearchTermsEditor"));
  const key = editor.openingElement.attributes.properties.find(attr => attr.name?.getText(file) === "key");
  const editorKey = (id, reportId) => vm.runInNewContext(key.initializer.expression.getText(file),
    { formulaEditor: { id }, report: { id: reportId } });
  assert.equal(editorKey("original", "original"), editorKey("original", "manual-search"));
  assert.notEqual(editorKey("original", "original"), editorKey("another", "another"));
  const children = [];
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node)) children.push(node.tagName.getText(file));
    ts.forEachChild(node, visit);
  }
  visit(editor);
  for (const name of ["SearchTermsEditor", "ReportFormulaPreview"])
    assert.equal(children.filter(tag => tag === name).length, 1);
});

test("查看前一步只更改本地视图，已完成的结果不会被撤销", () => {
  const file = source("src/modules/report/components/report-workspace.tsx");
  const node = find(file, n => ts.isVariableDeclaration(n) && n.name.getText(file) === "openReportView");
  const views = [];
  const context = { setReportView: view => views.push(view), setError() {} };
  evaluate(`globalThis.goBack = ${node.initializer.getText(file)};`, context);
  for (const view of ["evaluation", "review", "materials"]) context.goBack(view);
  assert.deepEqual(views, ["evaluation", "review", "materials"]);
  assert.ok(!file.text.includes('}/back`'));
});

test("已完成报告可从第四步返回提案评估，保留文献及用户确认事实", async () => {
  const { z } = require("zod");
  const file = fs.readFileSync("app/api/agent/reports/[id]/back/route.ts", "utf8");
  const state = {
    classifications: [{ patent: { id: "D1" } }],
    evaluationConfirmation: { proposalName: "提案", isUsedOnProduct: true, enforceability: "高", isStandardEssentialPatent: false },
    authorizationBasis: [{ name: "方案" }], evaluation: { proposalGrade: "A" }, conclusion: "原结论",
  };
  let status = "completed";
  const restarts = [];
  const modules = {
    zod: { z },
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/report/contracts": { reportWorkflowContextSchema: { parse: (value) => value } },
    "@/modules/report/domain/evaluation-confirmation": require("../../src/modules/report/domain/evaluation-confirmation.ts"),
    "@/modules/report/server/task-service": { getReportTask: async () => ({ id: "report", status, pendingApproval: null, state }) },
    "@/modules/report/server/runtime": { restartReportWorkflow: async (input) => {
      restarts.push(input);
      return { status: "awaiting_approval", pendingApproval: { kind: "evaluation-input" } };
    } },
  };
  const context = { exports: {}, require: (name) => modules[name], Response, console };
  vm.runInNewContext(ts.transpileModule(file, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const post = (kind) => context.exports.POST({ json: async () => ({ kind }) }, { params: Promise.resolve({ id: "report" }) });
  assert.equal((await post("final-report")).status, 200);
  const restored = restarts[0].state;
  assert.equal(restored.returnTo, "evaluation-input");
  assert.equal(restored.status, "active");
  assert.equal(restored.classifications, state.classifications);
  assert.equal(restored.evaluationConfirmation, state.evaluationConfirmation);
  assert.equal(restored.authorizationBasis, state.authorizationBasis);
  assert.equal("conclusion" in restored, false);
  assert.equal("evaluation" in restored, false);
  assert.equal((await post("classification-review")).status, 409);
  status = "active";
  assert.equal((await post("final-report")).status, 409);
  assert.equal(restarts.length, 1);
});
