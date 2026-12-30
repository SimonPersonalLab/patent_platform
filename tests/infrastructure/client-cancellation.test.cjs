const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
function harness(fetch, signalApi = AbortSignal) {
  const cleanup = [],
    states = [];
  const context = {
    exports: {},
    crypto,
    AbortController,
    AbortSignal: signalApi,
    Headers,
    Error,
    fetch,
    require(name) {
      if (name === "uuid") return require("uuid");
      assert.equal(name, "react");
      return {
        useCallback: callback => callback,
        useRef: (value) => ({ current: value }),
        useState: (value) => [value, (next) => states.push(next)],
        useEffect: (effect) => cleanup.push(effect()),
      };
    },
  };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync("src/shared/hooks/use-cancellable-operation.ts", "utf8"),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    context,
  );
  return { ...context.exports.useCancellableOperation(), isOperationAbort: context.exports.isOperationAbort, cleanup, states };
}
test("取消按钮中断原请求并向独立接口发送取消，结束取消中状态", async () => {
  const calls = [];
  const hook = harness(async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/cancel")) return { ok: true };
    return new Promise((_, reject) =>
      init.signal.addEventListener("abort", () => reject(init.signal.reason), {
        once: true,
      }),
    );
  });
  const operation = hook.begin();
  const request = hook.request("/api/model", { method: "POST" });
  const rejected = assert.rejects(
    request,
    (error) => error.name === "AbortError",
  );
  await hook.cancel();
  await rejected;
  assert.equal(calls[0].init.headers.get("x-operation-id"), operation.id);
  assert.equal(calls[0].init.signal.aborted, true);
  assert.equal(calls[1].url, `/api/agent/operations/${operation.id}/cancel`);
  assert.deepEqual(hook.states, [true, false]);
});
test("忽略中断而晚到的旧响应被客户端拒绝", async () => {
  let finish;
  const hook = harness(async (url) =>
    url.includes("/cancel")
      ? { ok: true }
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  hook.begin();
  const request = hook.request("/api/model");
  const rejected = assert.rejects(
    request,
    (error) => error.name === "AbortError",
  );
  await hook.cancel();
  finish({ ok: true });
  await rejected;
});
test("取消失败明确报错，仍可再次发送取消；旧操作结束不能清空新操作", async () => {
  let attempts = 0,
    header;
  const hook = harness(async (url, init) => {
    if (url.includes("/cancel")) return { ok: ++attempts > 1 };
    header = init.headers;
    return { ok: true };
  });
  const old = hook.begin();
  await assert.rejects(hook.cancel(), /取消请求未完成/);
  await hook.cancel();
  const next = hook.begin();
  hook.finish(old);
  await hook.request("/api/new");
  assert.equal(header.get("x-operation-id"), next.id);
  hook.finish(next);
});
test("离开页面时中断未完成任务并通知后端，不等待组件继续挂载", async () => {
  const calls = [];
  const hook = harness(async (url, init) => {
    calls.push({ url, init });
    return { ok: true };
  });
  const operation = hook.begin();
  hook.cleanup[0]();
  assert.equal(operation.controller.signal.aborted, true);
  assert.equal(calls[0].init.keepalive, true);
  assert.ok(calls[0].url.endsWith("/cancel"));
});

test("浏览器 DOMException 及跨上下文取消异常被识别，真实超时不被吞掉", () => {
  const hook = harness(async () => ({ ok: true }));
  const foreign = vm.runInNewContext('Object.assign(new Error("cancelled"), { name: "AbortError" })');
  assert.equal(foreign instanceof Error, false);
  assert.equal(hook.isOperationAbort(foreign), true);
  assert.equal(hook.isOperationAbort(new DOMException("cancelled", "AbortError")), true);
  assert.equal(hook.isOperationAbort(new DOMException("expired", "TimeoutError")), false);
  for (const value of [null, undefined, "AbortError", new Error("failed")]) assert.equal(hook.isOperationAbort(value), false);
});

test("交底书允许等待服务端十分钟预算，浏览器超时会通知取消且保留错误提示", async () => {
  const deadlines=[],calls=[];
  const signalApi={any:AbortSignal.any.bind(AbortSignal),timeout(ms){const controller=new AbortController();deadlines.push({ms,controller});return controller.signal;}};
  const hook=harness(async(url,init)=>{calls.push({url,init});if(url.endsWith('/cancel'))return {ok:true};return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));},signalApi);
  const operation=hook.begin();
  const pending=hook.request('/api/agent/disclosures/task',{method:'POST',headers:{'x-disclosure-action':'true'}});
  const rejected=assert.rejects(pending,/本次处理等待超时/);
  assert.equal(deadlines[0].ms,610000);
  deadlines[0].controller.abort(new DOMException('signal timed out','TimeoutError'));
  await rejected;
  assert.equal(operation.controller.signal.aborted,true);
  assert.equal(calls[1].url,`/api/agent/operations/${operation.id}/cancel`);
  assert.equal(deadlines[1].ms,15000);
});

test("开发模式清理后不会残留已取消操作，迟到结果仍被拒绝，新操作可继续", async () => {
  const calls = [];
  let resolveOld;
  const hook = harness(async (url, init) => {
    calls.push({ url, init });
    if (url === "/old") return new Promise(resolve => { resolveOld = resolve; });
    return { ok: true };
  });
  const old = hook.begin();
  const pending = hook.request("/old");
  const rejected = assert.rejects(pending, error => hook.isOperationAbort(error));
  hook.cleanup[0]();
  hook.cleanup[0]();
  assert.equal(old.controller.signal.aborted, true);
  assert.equal(calls.filter(call => call.url.endsWith("/cancel")).length, 1);
  await hook.request("/background");
  assert.equal(calls.at(-1).init.headers.has("x-operation-id"), false);
  const next = hook.begin();
  hook.finish(old);
  await hook.request("/new");
  assert.equal(calls.at(-1).init.headers.get("x-operation-id"), next.id);
  resolveOld({ ok: true });
  await rejected;
});

test("报告历史刷新在重复挂载时处理取消异常，并保留真实错误提示", async () => {
  const source = ts.createSourceFile("workspace.tsx", fs.readFileSync("src/modules/report/components/report-workspace.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
  const effect = find(source, node => ts.isCallExpression(node) && node.expression.getText(source) === "useEffect" && node.arguments[0]?.getText(source).includes("loadConversations(controller.signal)"));
  assert.ok(effect);
  const requests = [], errors = [];
  const context = { active: true, AbortController, Error,
    isOperationAbort: harness(async () => ({ ok: true })).isOperationAbort,
    setError: error => errors.push(error),
    loadConversations: signal => new Promise((_, reject) => {
      requests.push({ signal, reject });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  };
  vm.runInNewContext(`globalThis.effect = ${effect.arguments[0].getText(source)}`, context);
  const cleanup = context.effect();
  cleanup();
  context.effect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].signal.aborted, false);
  assert.deepEqual(errors, []);
  requests[1].reject(new Error("network unavailable"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ["network unavailable"]);
});
