require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const parser = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/patent-search/domain/formula.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: parser, Error });

function preview() {
  const states = [], refs = [], deps = [], cleanups = [], timers = new Map(), requests = [], values = [];
  let index = 0, timerId = 0;
  const react = {
    useState(initial) { const i = index++; if (!(i in states)) states[i] = initial; return [states[i], (value) => { states[i] = typeof value === "function" ? value(states[i]) : value; }]; },
    useRef(initial) { const i = index++; return refs[i] ||= { current: initial }; },
    useEffect(effect, next) {
      const i = index++;
      if (!deps[i] || next.some((value, j) => value !== deps[i][j])) {
        cleanups[i]?.(); deps[i] = next; cleanups[i] = effect();
      }
    },
  };
  const context = { exports: {}, AbortController, Error,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    fetch(url, options) { return new Promise((resolve) => requests.push({ url, options, resolve })); },
    require(name) {
      if (name === "react") return react;
      if (name === "@/modules/patent-search/domain/formula") return parser;
      if (name === "@/modules/patent-search/domain/formula-builder") return require("../../src/modules/patent-search/domain/formula-builder.ts");
      if (name === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      return { Button: "button", Textarea: "textarea" };
    },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/report/components/report-formula-preview.tsx", "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const onChange = (value) => values.push(value);
  return {
    values, requests,
    render(props) { index = 0; return context.exports.ReportFormulaPreview({ ...props, onChange }); },
    startRequest() { const next = [...timers.entries()][0]; assert.ok(next); timers.delete(next[0]); return next[1](); },
  };
}

test("第一步直接展示已有检索式；条件变化时清除旧式并请求更新，迟到结果不能覆盖新条件", async () => {
  const view = preview();
  const initial = { keywords: ["电机"], ipcCodes: ["H02K"], initialFormula: "TIAB=电机 AND IPC=H02K" };
  view.render(initial);
  assert.equal(view.values.at(-1).formula, '(TIAB-DWPI=("电机"))AND(IPC=(H02K))');
  assert.equal(view.values.at(-1).ready, true);
  assert.equal(view.requests.length, 0);
  view.render({ ...initial, keywords: ["电机", "转子"] });
  assert.equal(view.values.at(-1).ready, false);
  const staleRequest = view.startRequest();
  view.render({ ...initial, keywords: ["电机", "磁桥"], ipcCodes: [] });
  assert.equal(view.requests[0].options.signal.aborted, true);
  const latestRequest = view.startRequest();
  assert.equal(JSON.parse(view.requests[1].options.body).outputFormat, "format2");
  view.requests[1].resolve({ ok: true, json: async () => ({ formula: "TIAB=(电机 AND 磁桥)" }) });
  await latestRequest;
  view.requests[0].resolve({ ok: true, json: async () => ({ formula: "TIAB=(电机 AND 转子)" }) });
  await staleRequest;
  assert.equal(view.values.at(-1).formula, "TIAB=(电机 AND 磁桥)");
  assert.equal(view.values.at(-1).ready, true);
});

test("关键词清空或生成失败时禁止确认旧检索式", async () => {
  const view = preview();
  const props = { keywords: ["电机"], ipcCodes: [], initialFormula: "" };
  view.render(props);
  const request = view.startRequest();
  view.requests[0].resolve({ ok: false, json: async () => ({ error: "生成失败" }) });
  await request;
  assert.equal(view.values.at(-1).ready, false);
  assert.match(JSON.stringify(view.render(props)), /重新生成检索式/);
  view.render({ ...props, keywords: [] });
  assert.equal(view.values.at(-1).formula, "");
  assert.equal(view.values.at(-1).ready, false);
});

function findTextarea(tree) {
  if (!tree || typeof tree !== "object") return undefined;
  if (tree.type === "textarea") return tree;
  const children = tree.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findTextarea(child);
    if (found) return found;
  }
}

test("用户推荐词 OR 分组直接生成并保留，分组变化更新确认标识，重新生成不调用模型覆盖", () => {
  const view = preview();
  const base = { keywords: ["物联网", "散热"], ipcCodes: ["H01M"], keywordGroups: [], initialFormula: "" };
  view.render(base);
  assert.equal(view.requests.length, 0);
  const originalKey = view.values.at(-1).inputKey;
  const expanded = { ...base, keywords: ["物联网", "散热", "万物互联"], keywordGroups: [{ keywords: ["物联网", "万物互联"], operator: "OR" }] };
  view.render(expanded);
  assert.ok(view.values.at(-1).formula.includes('("物联网" OR "万物互联") AND ("散热")'));
  assert.notEqual(view.values.at(-1).inputKey, originalKey);
  const expected = view.values.at(-1).formula;
  function findRegenerate(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "button" && node.props.children === "按关键词重新生成") return node;
    for (const child of [node.props?.children].flat(Infinity)) { const found = findRegenerate(child); if (found) return found; }
  }
  findRegenerate(view.render(expanded)).props.onClick();
  view.render(expanded);
  assert.equal(view.values.at(-1).formula, expected);
  assert.equal(view.values.at(-1).ready, true);
  assert.equal(view.requests.length, 0);
  view.render({ ...expanded, keywordGroups: [] });
  assert.ok(!view.values.at(-1).formula.includes(" OR "));
});

test("模型限流降级成功时展示规则生成的检索式，允许编辑及确认并提示原因", async () => {
  const view = preview();
  const props = { keywords: ["电机", "转子"], ipcCodes: ["H02K"], initialFormula: "" };
  view.render(props);
  const pending = view.startRequest();
  const formula = '(TIAB-DWPI=(("电机") AND ("转子")))AND(IPC=(H02K))';
  view.requests[0].resolve({ ok: true, json: async () => ({ formula, groupingSource: "rules", notice: "模型接口限流，已按现有关键词使用 AND 连接生成检索式" }) });
  await pending;
  assert.equal(view.values.at(-1).ready, true);
  assert.equal(view.values.at(-1).formula, formula);
  const rendered = view.render(props);
  assert.equal(findTextarea(rendered).props.disabled, false);
  assert.match(JSON.stringify(rendered), /模型接口限流/);
  assert.doesNotMatch(JSON.stringify(rendered), /检索式生成失败/);
});

test("用户可将 AND 改为 OR，手动检索式保持不变并交给父组件确认", () => {
  const view = preview();
  const props = { keywords: ["电机", "转子"], ipcCodes: ["H02K"], initialFormula: '(H02K) AND ("电机") AND ("转子")' };
  view.render(props);
  const editor = findTextarea(view.render(props));
  assert.equal(editor.props.disabled, false);
  const edited = '(H02K) AND (("电机") OR ("转子"))';
  editor.props.onChange({ target: { value: edited } });
  assert.equal(view.values.at(-1).formula, edited);
  assert.equal(view.values.at(-1).ready, true);
  assert.equal(findTextarea(view.render(props)).props.value, edited);
  assert.equal(view.requests.length, 0, "编辑运算符不调用模型覆盖用户修改");
  function matches(node, terms) {
    if (node.type === "term") return terms.includes(node.value);
    if (node.type === "and") return matches(node.left, terms) && matches(node.right, terms);
    if (node.type === "or") return matches(node.left, terms) || matches(node.right, terms);
    return !matches(node.child, terms);
  }
  assert.equal(matches(parser.parsePatentFormula(props.initialFormula), ["H02K", "电机"]), false);
  assert.equal(matches(parser.parsePatentFormula(edited), ["H02K", "电机"]), true);
});

test("括号缺失、空式或超长时保留用户草稿并禁止提交，改正后恢复", () => {
  const view = preview();
  const props = { keywords: ["电机"], ipcCodes: [], initialFormula: '("电机")' };
  view.render(props);
  for (const invalid of ['("电机" AND', "", "电".repeat(2001)]) {
    findTextarea(view.render(props)).props.onChange({ target: { value: invalid } });
    assert.equal(view.values.at(-1).ready, false);
    const tree = view.render(props);
    assert.equal(findTextarea(tree).props.value, invalid);
    assert.equal(findTextarea(tree).props["aria-invalid"], true);
  }
  findTextarea(view.render(props)).props.onChange({ target: { value: '(电机 OR 电动机)' } });
  assert.equal(view.values.at(-1).ready, true);
  assert.equal(findTextarea(view.render({ ...props, disabled: true })).props.disabled, true);
});

test("历史恢复未完成的手动检索式和检索方式，不触发重新生成", () => {
  const view = preview();
  const props = { keywords: ["电机"], ipcCodes: ["H02K"], initialFormula: "电机",
    savedPreview: { formula: '("电机" AND', mode: "keywords" } };
  view.render(props);
  const latest = view.values.at(-1);
  assert.equal(latest.formula, props.savedPreview.formula);
  assert.equal(latest.mode, "keywords");
  assert.equal(latest.ready, false);
  assert.equal(view.requests.length, 0);
});
