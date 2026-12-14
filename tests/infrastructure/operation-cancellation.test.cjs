require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  runCancellableOperation,
  cancelOperation,
  onOperationCancel,
  operationSignal,
  assertOperationActive,
  bindOperationAlias,
  OperationCancelledError,
  cancellableRequest,
} = require("../../src/infrastructure/operations/cancellation.ts");
const {
  operationFetch,
} = require("../../src/infrastructure/operations/fetch.ts");
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
test("取消忽略信号的模型时也立即结束等待、释放锁，迟到结果不回写", async () => {
  const started = deferred(),
    model = deferred();
  let locked = true,
    commits = 0,
    cleanups = 0;
  const id = crypto.randomUUID();
  const run = runCancellableOperation("owner", id, async () => {
    await onOperationCancel(async () => {
      locked = false;
      cleanups++;
    });
    started.resolve();
    await model.promise;
    assertOperationActive();
    commits++;
  });
  const rejected = assert.rejects(run, OperationCancelledError);
  await started.promise;
  await cancelOperation("owner", id);
  await rejected;
  assert.equal(locked, false);
  assert.equal(cleanups, 1);
  model.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(commits, 0);
});
test("不同用户不能取消他人操作；正常完成不触发取消清理", async () => {
  const ready = deferred(),
    gate = deferred(),
    id = crypto.randomUUID();
  let cleaned = false;
  const run = runCancellableOperation("alice", id, async () => {
    await onOperationCancel(async () => {
      cleaned = true;
    });
    ready.resolve();
    return gate.promise;
  });
  await ready.promise;
  assert.equal(await cancelOperation("bob", id), false);
  gate.resolve("ok");
  assert.equal(await run, "ok");
  assert.equal(cleaned, false);
});
test("取消先于执行到达时，后续请求不会启动模型", async () => {
  const id = crypto.randomUUID();
  let calls = 0;
  await cancelOperation("owner", id);
  await assert.rejects(
    runCancellableOperation("owner", id, async () => {
      calls++;
    }),
    OperationCancelledError,
  );
  assert.equal(calls, 0);
});
test("加载历史运行任务后可通过任务操作编号取消，不依赖原页面请求编号", async () => {
  const requestId = crypto.randomUUID(),
    taskOperation = crypto.randomUUID(),
    started = deferred();
  const run = runCancellableOperation("owner", requestId, async () => {
    bindOperationAlias("owner", taskOperation);
    started.resolve();
    return new Promise(() => {});
  });
  const rejected = assert.rejects(run, OperationCancelledError);
  await started.promise;
  assert.equal(await cancelOperation("owner", taskOperation), true);
  await rejected;
  assert.equal(await cancelOperation("owner", requestId), false);
});
test("整体预算超时结束无响应任务并执行清理", async () => {
  let cleaned = false;
  await assert.rejects(
    runCancellableOperation(
      "owner",
      crypto.randomUUID(),
      async () => {
        await onOperationCancel(async () => {
          cleaned = true;
        });
        return new Promise(() => {});
      },
      { timeoutMs: 20 },
    ),
    (error) => error instanceof OperationCancelledError && error.timedOut,
  );
  assert.equal(cleaned, true);
});
test("取消等待异步锁释放结束，清理不会被重复执行", async () => {
  const id = crypto.randomUUID(),
    started = deferred(),
    cleanupStarted = deferred(),
    release = deferred();
  let count = 0,
    ended = false;
  const run = runCancellableOperation("owner", id, async () => {
    await onOperationCancel(async () => {
      count++;
      cleanupStarted.resolve();
      await release.promise;
    });
    started.resolve();
    return new Promise(() => {});
  });
  const rejected = assert.rejects(run, OperationCancelledError);
  await started.promise;
  const cancelling = cancelOperation("owner", id).then(() => {
    ended = true;
  });
  await cleanupStarted.promise;
  assert.equal(ended, false);
  release.resolve();
  await cancelling;
  await rejected;
  assert.equal(count, 1);
});
test("请求断开时清理任务；已断开的请求不执行正文", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const response = await cancellableRequest(
    new Request("http://localhost", { signal: controller.signal }),
    "owner",
    async () => {
      calls++;
      return Response.json({ ok: true });
    },
  );
  assert.equal(response.status, 499);
  assert.equal(calls, 0);
});
test("任务取消会将 AbortSignal 传入真实模型 fetch 适配器", async () => {
  const original = global.fetch,
    id = crypto.randomUUID(),
    ready = deferred();
  let signal;
  global.fetch = async (_url, init) => {
    signal = init.signal;
    ready.resolve();
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  };
  try {
    const run = runCancellableOperation("owner", id, () =>
      operationFetch("http://model.invalid/chat", { method: "POST" }),
    );
    const rejected = assert.rejects(run, OperationCancelledError);
    await ready.promise;
    await cancelOperation("owner", id);
    await rejected;
    assert.equal(signal.aborted, true);
  } finally {
    global.fetch = original;
  }
});
test("取消已完成的旧操作不会影响新操作，也不重复清理", async () => {
  const old = crypto.randomUUID(),
    next = crypto.randomUUID(),
    ready = deferred(),
    gate = deferred();
  await runCancellableOperation("owner", old, async () => "done");
  const run = runCancellableOperation("owner", next, async () => {
    ready.resolve();
    await gate.promise;
    return operationSignal().aborted;
  });
  await ready.promise;
  await cancelOperation("owner", old);
  gate.resolve();
  assert.equal(await run, false);
});
test("取消与领取任务锁交错时，晚拿到的锁仍会释放", async () => {
  const gate = deferred(),
    started = deferred(),
    released = deferred(),
    id = crypto.randomUUID();
  let locked = false,
    commits = 0;
  const run = runCancellableOperation("owner", id, async () => {
    started.resolve();
    await gate.promise;
    locked = true;
    await onOperationCancel(async () => {
      locked = false;
      released.resolve();
    });
    assertOperationActive();
    commits++;
  });
  const rejected = assert.rejects(run, OperationCancelledError);
  await started.promise;
  await cancelOperation("owner", id);
  await rejected;
  gate.resolve();
  await released.promise;
  assert.equal(locked, false);
  assert.equal(commits, 0);
});
test("长连接在初始化期间收到取消，会等待清理注册并只清理一次", async () => {
  const { registerStreamOperation, cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");
  const operation = registerStreamOperation("early-stream-owner", "early-stream-id");
  let cleaned = 0;
  let finished = false;
  const cancel = cancelOperation("early-stream-owner", "early-stream-id").then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  operation.onCancel(async () => { cleaned++; });
  await cancel;
  assert.equal(cleaned, 1);
  assert.equal(operation.signal.aborted, true);
  operation.finish();
});
