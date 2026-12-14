require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm"), ts = require("typescript");
const { patentNumberForAnalysis } = require("../../src/modules/patents/domain/patent-number.ts");
const result = { fileName: "专利", result: { inventionName: "电池", technicalField: "电池", technicalProblem: "散热", technicalSolution: "液冷板", technicalEffect: "温度均衡" }, meta: { truncated: false } };
function component(request) {
  const states = [], calls = []; let cursor = 0, cancelled = 0;
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  const operation = { begin: () => ({}), finish() {}, cancel: async () => { cancelled++; }, request: async (url, init) => { calls.push({ url, init }); return request(url, init); } };
  const modules = {
    react: { useState: value => { const i = cursor++; if (!(i in states)) states[i] = value; return [states[i], v => { states[i] = v; }]; }, useRef: value => { const i = cursor++; if (!(i in states)) states[i] = { current: value }; return states[i]; } },
    "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": { FileSearch: "icon", Loader2: "loading-icon" },
    "@/shared/ui/button": { Button: "button" },
    "@/shared/ui/dialog": Object.fromEntries(["Dialog", "DialogContent", "DialogDescription", "DialogHeader", "DialogTitle", "DialogTrigger"].map(name => [name, name])),
    "@/shared/hooks/use-cancellable-operation": { useCancellableOperation: () => operation, isOperationAbort: e => e?.name === "AbortError" },
    "../domain/patent-number": { patentNumberForAnalysis },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/patents/components/patent-quick-analysis.tsx", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText,
    { exports, require: name => modules[name] || require(name), Error, TypeError, SyntaxError });
  const render = () => { cursor = 0; return exports.PatentQuickAnalysis({ number: "123456789", kind: "B", title: "电池专利" }); };
  const nodes = () => { const out = []; function visit(node) { if (!node || typeof node !== "object") return; out.push(node); [node.props?.children].flat(Infinity).forEach(visit); } visit(render()); return out; };
  return { render, nodes, calls, cancelled: () => cancelled, click: () => nodes().find(node => node.props?.["aria-label"] === "快速解析：电池专利").props.onClick() };
}
test("补全独立存储的文献类型，保留已有类型，拒绝无效号码", () => {
  assert.equal(patentNumberForAnalysis("123456789", "B"), "CN123456789B");
  assert.equal(patentNumberForAnalysis("CN123456789A", "B"), "CN123456789A");
  assert.equal(patentNumberForAnalysis("用户上传：材料"), null);
});
test("点击后调用正文解析接口，重复打开复用结果，保持检索卡片页面", async () => {
  const c = component(async () => ({ ok: true, json: async () => ({ success: true, data: { analyses: [result] } }) }));
  c.render(); assert.equal(c.calls.length, 0);
  c.click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.calls[0].url, "/api/patent/parse/numbers");
  assert.deepEqual(JSON.parse(c.calls[0].init.body), { numbers: ["CN123456789B"] });
  assert.match(JSON.stringify(c.render()), /液冷板/);
  c.click(); assert.equal(c.calls.length, 1);
});
test("失败后显示原因且可重试，关闭弹窗取消请求并忽略迟到结果", async () => {
  let resolve;
  const c = component(() => new Promise(r => { resolve = r; }));
  c.click(); c.render().props.onOpenChange(false);
  assert.equal(c.cancelled(), 1);
  resolve({ ok: true, json: async () => ({ success: true, data: { analyses: [result] } }) });
  await new Promise(r => setImmediate(r));
  assert.doesNotMatch(JSON.stringify(c.render()), /液冷板/);
  const failed = component(async () => ({ ok: false, json: async () => ({ error: "数据库正文不足" }) }));
  failed.click(); await new Promise(r => setImmediate(r));
  assert.match(JSON.stringify(failed.render()), /数据库正文不足/);
  failed.nodes().find(n => n.type === "button" && n.props.children === "重试解析").props.onClick();
  await new Promise(r => setImmediate(r)); assert.equal(failed.calls.length, 2);
});
