const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const vm = require("node:vm");

function setup() {
  const refs = [], effects = [], tasks = new Map(), listeners = new Map();
  let cursor = 0, effectCursor = 0, frame = 0, endPosition = 1000;
  const container = {
    scrollTop: 0, scrollHeight: 5000, clientHeight: 400,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: (selector) => selector === "[data-answer-end]"
      ? [{ getBoundingClientRect: () => ({ bottom: endPosition - container.scrollTop }) }]
      : [{}],
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  const exports = {};
  const observers = [];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(
    "src/modules/workspace/client/use-chat-follow-scroll.ts", "utf8",
  ), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports,
    require: () => ({
      useRef: (value) => refs[cursor++] ||= { current: value },
      useState: (value) => [value, () => {}],
      useCallback: (fn) => fn,
      useEffect: (fn) => { effects[effectCursor++] = fn; },
    }),
    requestAnimationFrame: (fn) => { tasks.set(++frame, fn); return frame; },
    cancelAnimationFrame: (id) => tasks.delete(id),
    ResizeObserver: class {
      constructor(fn) { this.fn = fn; observers.push(this); }
      observe() {} disconnect() {}
    },
  });
  const render = (id = "answer", reset = false) => {
    cursor = 0; effectCursor = 0;
    const result = exports.useChatFollowScroll({ current: container }, {}, id, "chat", true);
    // 第二次内容更新不运行依赖消息ID的重置 effect。
    effects.forEach((fn, index) => { if (index !== 0 || reset) fn(); });
    for (const fn of tasks.values()) fn();
    tasks.clear();
    return result;
  };
  return { container, listeners, observers, render, tasks,
    setEnd: (value) => { endPosition = value; } };
}

test("正文增长时跟随正文末尾，不滚入下方很长的引用列表", () => {
  const ctx = setup();
  ctx.render("answer", true);
  assert.equal(ctx.container.scrollTop, 632);
  ctx.setEnd(1200);
  ctx.render();
  assert.equal(ctx.container.scrollTop, 832);
  assert.ok(ctx.container.scrollTop < ctx.container.scrollHeight - ctx.container.clientHeight);
});

test("用户向上查看时停止跟随，点击跟随回答后恢复；新消息重新开启", () => {
  const ctx = setup();
  const result = ctx.render("answer", true);
  ctx.listeners.get("wheel")({ deltaY: -100 });
  ctx.container.scrollTop = 200;
  ctx.setEnd(1500);
  ctx.render();
  assert.equal(ctx.container.scrollTop, 200);
  result.resume();
  assert.equal(ctx.container.scrollTop, 1132);
  ctx.listeners.get("wheel")({ deltaY: -10 });
  ctx.setEnd(1800);
  ctx.render("new-answer", true);
  assert.equal(ctx.container.scrollTop, 1432);
});
