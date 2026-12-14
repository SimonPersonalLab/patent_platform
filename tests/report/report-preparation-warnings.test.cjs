require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { renderToStaticMarkup } = require("react-dom/server");
const { AlertMessage } = require("../../src/shared/ui/alert.tsx");
const file = ts.createSourceFile("workspace.tsx", fs.readFileSync("src/modules/report/components/report-workspace.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(node) {
  if (ts.isConditionalExpression(node) && node.whenTrue.getText(file).includes('aria-label="待核查事项"')) return node;
  return ts.forEachChild(node, find);
}
const node = find(file);
assert.ok(node);
function render(pending, report, strategy) {
  const context = { exports: {}, tool: "formula", pending, report, strategy, AlertMessage, require: () => require("react/jsx-runtime") };
  vm.runInNewContext(ts.transpileModule(`globalThis.result = (${node.getText(file)});`, {
    fileName: "warning.tsx", compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  return context.result;
}
test("可继续的部分失败以待核查事项逐条展示，去重且不混入正常分组说明", () => {
  const warning = "原文片段 1–10｜技术保护点：模型接口限流（HTTP 429）";
  const tree = render({ kind: "strategy" }, { state: { disclosure: { parseWarnings: [warning] } } }, { warnings: [warning, "IPC 推荐超时"], explanation: "独立关键词使用 AND" });
  const markup = renderToStaticMarkup(tree);
  assert.match(markup, /data-slot="alert"/);
  assert.match(markup, /data-tone="warning"/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /aria-label="待核查事项"/);
  const items = tree.props.children[1].props.children;
  assert.equal(items.length, 2);
  assert.equal(items[0].props.children, warning);
  assert.doesNotMatch(markup, /独立关键词使用 AND/);
});
test("没有异常时不显示警告，历史记录加载也能从报告状态恢复警告", () => {
  assert.equal(render({ kind: "strategy" }, { state: {} }, { explanation: "未确认同义关系的词使用 AND" }), null);
  assert.equal(render({ kind: "classification-review" }, { state: { disclosure: { parseWarnings: ["警告"] } } }, {}), null);
  const tree = render({ kind: "strategy" }, { state: { disclosure: { parseWarnings: ["核心技术方案原文编号核验失败"] } } }, {});
  assert.ok(renderToStaticMarkup(tree).includes("原文编号核验失败"));
});
