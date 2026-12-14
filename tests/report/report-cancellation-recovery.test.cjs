require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const source = ts.createSourceFile(
  "workflow.ts",
  fs.readFileSync(
    "src/modules/report/server/workflows/report-workflow.ts",
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
);
function find(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, (child) => find(child, predicate));
}
function execute(name, context) {
  const declaration = find(
    source,
    (node) =>
      ts.isVariableDeclaration(node) && node.name.getText(source) === name,
  );
  const property = declaration.initializer.arguments[0].properties.find(
    (item) => item.name?.getText(source) === "execute",
  );
  vm.runInNewContext(
    ts.transpileModule(
      `globalThis.execute=${property.initializer.getText(source)};`,
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText,
    context,
  );
  return context.execute;
}
test("重建取消的第二步时先恢复候选文献审批，不提前运行类型判断", async () => {
  let suspended;
  const run = execute("selectDocumentsStep", {});
  await run({
    inputData: {
      reportId: "task",
      returnTo: "document-selection",
      searchResult: { items: [{ id: "D1" }] },
      uploadedReferences: [],
    },
    suspend: (value) => {
      suspended = value;
    },
  });
  assert.equal(suspended.kind, "document-selection");
  assert.equal(suspended.data.items[0].id, "D1");
});
test("恢复最终确认点使用已保存评级和结论，不重复调用模型", async () => {
  const input = {
    returnTo: "final-report",
    evaluation: { proposalGrade: "A" },
    conclusion: "用户已经审阅的结论",
    reportDate: "2026/10/27",
  };
  const context = {
    streamConclusion: () => {
      throw new Error("不得重新生成结论");
    },
    buildConfirmedReportEvaluation: () => {
      throw new Error("不得重新评估");
    },
  };
  assert.equal(
    await execute("evaluateProposalStep", context)({ inputData: input }),
    input,
  );
  assert.equal(
    await execute("generateConclusionStep", context)({ inputData: input }),
    input,
  );
});
