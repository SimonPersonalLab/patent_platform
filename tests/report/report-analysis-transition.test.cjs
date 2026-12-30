require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const source = ts.createSourceFile("workspace.tsx", fs.readFileSync("src/modules/report/components/report-workspace.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, (child) => find(child, predicate));
}
test("进入或恢复选篇步骤不会自动分析，只有报告材料页确认后提交选篇", async () => {
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "resume" &&
        node.arguments[0].text === "document-selection") calls.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(calls.length, 1);
  const select = find(source, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === "ReportPatentSelection");
  const next = select.attributes.properties.find(attr => attr.name?.getText(source) === "onContinue").initializer.expression;
  const requests = [], tabs = [], materials = [];
  const bring = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "bringToReport").initializer;
  const context = { resume: (...args) => requests.push(args), chooseTool: tab => tabs.push(tab), uploadedReferences: [],
    selectionItems: [{ id: "D2", docNumber: "212485369", kind: "U" }], publications: [], picked: [],
    patentNumberForAnalysis: (number, kind) => number + kind, setPublications: items => assert.equal(items.length, 0),
    selection: ["D2"], searchTask: {id:"search"}, setMaterialTask: value => materials.push(value.id), setMaterialIds: ids => materials.push(...ids),
    reportSolution: () => "", setReportView: view => materials.push(view), isSelection: true, materialTask: { id: "search" }, selected: [{ id: "D2" }], solution: "某项技术方案的内容用于当前已选专利文献的比对。", fixedSolution: true };
  const action = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "submitMaterials").initializer;
  vm.runInNewContext(ts.transpileModule('const bringToReport = ' + bring.getText(source) + ';globalThis.next = ' + next.getText(source) + ';globalThis.submit = ' + action.getText(source),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText, context);
  context.next();
  assert.deepEqual(tabs, ["report"]);
  assert.deepEqual(materials, ["search", "D2", "materials"]);
  assert.equal(requests.length, 0);
  await context.submit([]);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [["document-selection", "approve", { selectedPatentIds: ["D2"], uploadedReferences: [], publicationNumbers: [] }]]);

});

test("第一步等待检索筛选，收到候选文献后才进入第二步", () => {
  const declaration = find(source, (node) => ts.isVariableDeclaration(node) && node.name.getText(source) === "currentStep");
  const expression = ts.transpileModule(`globalThis.step = ${declaration.initializer.getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const waiting = { report: { status: "awaiting_approval" }, stage: "strategy", pending: { kind: "strategy" }, busy: true };
  vm.runInNewContext(expression, waiting);
  assert.equal(waiting.step, 0);
  const analyzing = { ...waiting, stage: "document-selection", pending: { kind: "document-selection" } };
  vm.runInNewContext(expression, analyzing);
  assert.equal(analyzing.step, 1);
  for (const stage of ["classify-report-documents", "classification-review", "evaluation-input", "final-report"]) {
    const state = { report: { status: "awaiting_approval" }, stage };
    vm.runInNewContext(expression, state);
    assert.equal(state.step, 2);
  }
});

function runPoll(state) {
  state.restoring ??= { current: null };
  state.report.id ??= "running-task";
  const poll = find(source, (node) => ts.isCallExpression(node) && node.expression.getText(source) === "useEffect" && node.arguments[0]?.getText(source).includes("setTimeout(refresh"));
  const saving = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "savingFormula");
  const request = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "pollReport");
  const code = ts.transpileModule(`const pending = report.pendingApproval;
    const ${saving.getText(source)};
    const ${request.getText(source)};
    globalThis.run = ${poll.arguments[0].getText(source)}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, state);
  return state.run();
}

test("从详情返回时轮询正在分析的报告，完成后恢复结果而不再次提交分析", async () => {
  const timers = new Map();
  let id = 0, result;
  const requests = [];
  const state = {
    active: true, busy: false, cancellingReport: false, report: { status: "active" }, activeConversationId: "report-id",
    AbortController,
    setTimeout(fn) { timers.set(++id, fn); return id; }, clearTimeout(key) { timers.delete(key); },
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ report: { status: "awaiting_approval", pendingApproval: { kind: "classification-review" } } }) }; },
    setReport(value) { result = value; },
  };
  state.operation = { request: (...args) => state.fetch(...args) };
  const cleanup = runPoll(state);
  await [...timers.values()][0]();
  assert.equal(result.pendingApproval.kind, "classification-review");
  assert.match(requests[0].url, /conversationId=report-id/);
  assert.equal(requests[0].options.headers["x-report-task"], "running-task");
  assert.equal(requests[0].options.method, undefined, "只查询状态，不重新发起分类");
  cleanup();
  assert.equal(requests[0].options.signal.aborted, true);
});

test("异步补充分析恢复原报告时展示失败原因", async () => {
  let refresh, report, error;
  const restored = { status: "awaiting_approval", pendingApproval: { kind: "classification-review" }, errorMessage: "补充文献分析未完成，原有结果已保留，请重试。" };
  const context = {
    active: true, busy: false, cancellingReport: false, report: { status: "active" }, activeConversationId: "conversation", AbortController,
    setTimeout(fn) { refresh = fn; return 1; }, clearTimeout() {},
    fetch: async () => ({ ok: true, json: async () => ({ report: restored }) }),
    setReport(value) { report = value; }, setError(value) { error = value; },
  };
  context.operation = { request: (...args) => context.fetch(...args) };
  const cleanup = runPoll(context);
  await refresh();
  assert.equal(report, restored);
  assert.equal(error, restored.errorMessage);
  cleanup();
});

test("生成检索式时轮询断网会隐藏进度条并提示，重连后清除提示并恢复结果", async () => {
  let refresh, report, error;
  const context = {
    active: true, busy: false, cancellingReport: false, activeConversationId: "conversation", AbortController,
    report: { status: "active", currentStage: "prepare-report-strategy" }, formulaStage: null,
    setTimeout(fn) { refresh = fn; return 1; }, clearTimeout() {},
    fetch: async () => { throw new Error("offline"); },
    setReport(value) { report = value; }, setError(value) { error = value; },
  };
  context.operation = { request: (...args) => context.fetch(...args) };
  const cleanup = runPoll(context);
  const stage = find(source, node => ts.isVariableDeclaration(node) && node.name.getText(source) === "progressStage");
  await refresh();
  assert.match(error, /暂时无法读取检索式进度/);
  context.error = error;
  assert.equal(vm.runInNewContext(stage.initializer.getText(source), context), null);
  const ready = { status: "awaiting_approval", pendingApproval: { kind: "strategy" } };
  context.fetch = async () => ({ ok: true, json: async () => ({ report: ready }) });
  await refresh();
  assert.equal(error, "");
  assert.equal(report, ready);
  cleanup();
});
