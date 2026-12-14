require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm"), ts = require("typescript");
function load(fetch) {
  let effect;
  const timers = [], updates = [];
  const context = { exports: {}, AbortController, fetch, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    require(name) {
      if (name === "react") return { useEffect: fn => { effect = fn; }, useState: initial => [initial, value => updates.push(value)], useId: () => "ipc", useRef: () => ({ current: null }) };
      if (name === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (name === "@/shared/ui/hover-card") return { HoverCard: "HoverCard", HoverCardTrigger: "HoverCardTrigger", HoverCardContent: "HoverCardContent" };
      if (name === "@/shared/ui/alert") return { AlertMessage: "AlertMessage" };
      throw Error(name);
    },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("src/modules/patent-search/components/ipc-code-editor.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  return { ...context.exports, updates, run: () => { const cleanup = effect(); timers.forEach(fn => fn()); return cleanup; } };
}
const settle = () => new Promise(setImmediate);

test("可聚焦的 Hover Card 展示部、大类、小类、大组及多级小组，标记当前分类号", () => {
  const module = load(async () => ({ ok: true }));
  const ancestors = [
    ["H", "电学"], ["H01", "电气元件"], ["H01M", "化学能转化"], ["H01M10/00", "二次电池"], ["H01M10/05", "非水电解质蓄电池"],
  ].map(([code, description]) => ({ code, description }));
  const tree = module.IpcCodeBadge({ code: "H01M10/052", lookup: { ancestors: { "H01M10/052": ancestors }, descriptions: { "H01M10/052": "锂蓄电池" }, status: "ready" } });
  assert.equal(tree.type, "HoverCard");
  const [trigger, content] = tree.props.children;
  assert.equal(trigger.type, "HoverCardTrigger");
  assert.equal(content.type, "HoverCardContent");
  const button = trigger.props.children;
  assert.equal(button.type, "button");
  assert.equal(button.props.type, "button");
  assert.equal(button.props["aria-label"], "H01M10/052 中文含义");
  assert.equal(button.props.disabled, undefined, "任务处理中仍可查看释义");
  button.props.onClick();
  assert.equal(module.updates.at(-1), true);
  tree.props.onOpenChange(false);
  assert.equal(module.updates.at(-1), false);
  assert.match(content.props.className, /100vw-2rem/);
  assert.match(content.props.className, /whitespace-normal break-words/);
  assert.match(content.props.className, /overflow-y-auto/);
  const rows = content.props.children.find(child => child.type === "ol").props.children;
  assert.equal(rows.length, 6);
  const levels = ["部", "大类", "小类", "大组", "小组", "小组"];
  for (const [i, item] of [...ancestors, { code: "H01M10/052", description: "锂蓄电池" }].entries()) {
    const row = JSON.stringify(rows[i]);
    assert.ok(row.includes(JSON.stringify(item.code)));
    assert.ok(row.includes(JSON.stringify(item.description)));
    assert.ok(row.includes(JSON.stringify(levels[i])));
    assert.equal(rows[i].props["aria-current"], i === 5 ? "true" : undefined);
  }
});

test("IPC 释义去重、规范空格版本号，按20条分批读取字典原文", async () => {
  const requests = [];
  const module = load(async (_path, options) => {
    const codes = JSON.parse(options.body).codes; requests.push(codes);
    return { ok: true, json: async () => ({
      descriptions: Object.fromEntries(codes.map(code => [code, "字典中文原文"])),
      ancestors: Object.fromEntries(codes.map(code => [code, [{ code: "H", description: "电学" }]])),
    }) };
  });
  module.useIpcMeanings(["h01m 10/052 (2010.01)", "H01M10/052", ...Array.from({ length: 23 }, (_, n) => `H01M10/${1000+n}`)]);
  module.run(); await settle();
  assert.deepEqual(requests.map(batch => batch.length), [20, 4]);
  assert.equal(requests.flat().filter(code => code === "H01M10/052").length, 1);
  assert.equal(module.updates[0].descriptions["H01M10/052"], "字典中文原文");
  assert.equal(Object.keys(module.updates[0].ancestors).length, 24);
  assert.equal(module.updates[0].ancestors["H01M10/052"][0].description, "电学");
});

test("编辑或翻页后取消旧请求，不把旧编号的释义覆盖到新值", async () => {
  let resolve, signal;
  const module = load((_path, options) => { signal = options.signal; return new Promise(done => { resolve = done; }); });
  module.useIpcMeanings(["H01M10/052"]);
  const cleanup = module.run(); cleanup();
  assert.equal(signal.aborted, true);
  resolve({ ok: true, json: async () => ({ descriptions: { "H01M10/052": "旧结果" } }) });
  await settle();
  assert.equal(module.updates.length, 0);
});

test("字典故障明确标记错误，不回退到模型推荐理由", async () => {
  const module = load(async () => ({ ok: false }));
  module.useIpcMeanings(["H01M10/052"]); module.run(); await settle();
  assert.equal(module.updates[0].status, "error");
  const badge = JSON.stringify(module.IpcCodeBadge({ code: "H01M10/052", lookup: module.updates[0] }));
  assert.match(badge, /暂时无法读取 IPC 中文释义/);
  assert.match(badge, /"type":"AlertMessage"/);
  assert.match(badge, /"tone":"error"/);
  const missing = JSON.stringify(module.IpcCodeBadge({ code: "H01M10/052", lookup: { ancestors: { "H01M10/052": [{ code: "H", description: "电学" }] }, descriptions: {}, status: "ready" } }));
  assert.match(missing, /字典暂未收录/);
  assert.match(missing, /电学/);
});
