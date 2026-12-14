require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  withProcessTrace,
  traceStage,
  recordProcessError,
  recordProcessSnapshot,
} = require("../../src/infrastructure/observability/process-trace.ts");
const { readEvents } = require("../../tools/strategy-diagnostics/logs.cjs");
const options = (directory) => ({ enabled: true, directory, console: false });
function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "patent-process-trace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("应用停滞时限与累计上限在日志中明确区分，不误报为执行异常", async t => {
  const dir = directory(t);
  const { OperationCancelledError } = require("../../src/infrastructure/operations/cancellation.ts");
  await withProcessTrace("budgets", async () => {
    recordProcessError("analysis.idle", new OperationCancelledError(true, "idle"));
    recordProcessError("analysis.maximum", new OperationCancelledError(true, "overall"));
    return Response.json({ ok: true });
  }, options(dir));
  const errors = readEvents(dir).filter(event => event.event === "stage.error");
  assert.deepEqual(errors.map(event => event.reason), ["timeout", "timeout"]);
  assert.deepEqual(errors.map(event => event.timeoutKind), ["idle", "overall"]);
  assert.deepEqual(errors.map(event => event.deadlineScope), ["stage", "overall"]);
});

test("提取快照仅保存摘要、版本及计数，不能把正文或凭证写入快照字段", async (t) => {
  const dir = directory(t);
  await withProcessTrace("extract", async () => {
    recordProcessSnapshot("report.features.input", { inputHash: "a".repeat(64), outputHash: "PRIVATE MATERIAL", configHash: "b".repeat(64), policyVersion: "2026-11-05-v1", itemCount: 2, body: "secret-key" });
    return Response.json({ ok: true });
  }, options(dir));
  const event = readEvents(dir).find(e => e.event === "stage.snapshot");
  assert.equal(event.inputHash, "a".repeat(64));
  assert.equal(event.configHash, "b".repeat(64));
  assert.equal(event.outputHash, undefined);
  assert.equal(event.itemCount, 2);
  assert.ok(!JSON.stringify(event).includes("PRIVATE MATERIAL"));
  assert.ok(!JSON.stringify(event).includes("secret-key"));
});
test("真实请求包装保留 HTTP 状态和正文，按阶段写日志并返回请求编号", async (t) => {
  const dir = directory(t);
  const response = await withProcessTrace(
    "upload",
    async () => {
      await traceStage("parse", async () => "PRIVATE MATERIAL SECRET");
      return Response.json({ value: "业务正文" }, { status: 201 });
    },
    options(dir),
  );
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { value: "业务正文" });
  const id = response.headers.get("X-Process-Trace-Id");
  const events = readEvents(dir);
  assert.ok(events.every((event) => event.traceId === id));
  assert.deepEqual(
    events.map((event) => event.event),
    ["request.start", "stage.start", "stage.end", "request.end"],
  );
  assert.equal(events[2].characters, 23);
  assert.equal(events.at(-1).status, "passed");
  assert.ok(!JSON.stringify(events).includes("PRIVATE MATERIAL"));
});
test("并发请求及并行子阶段的请求编号独立，不发生串线", async (t) => {
  const dir = directory(t);
  const requests = await Promise.all(
    ["one", "two"].map((name) =>
      withProcessTrace(
        name,
        async () => {
          await Promise.all(
            ["parse", "save"].map((stage) =>
              traceStage(`${name}.${stage}`, async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return [];
              }),
            ),
          );
          return Response.json({ ok: true });
        },
        options(dir),
      ),
    ),
  );
  const ids = requests.map((response) =>
    response.headers.get("X-Process-Trace-Id"),
  );
  assert.notEqual(ids[0], ids[1]);
  const events = readEvents(dir);
  for (const [index, name] of ["one", "two"].entries()) {
    const own = events.filter((event) => event.traceId === ids[index]);
    assert.equal(own.length, 6);
    assert.ok(
      own.every(
        (event) =>
          event.operation === name &&
          (!event.stage || event.stage.startsWith(name)),
      ),
    );
  }
});
test("被业务捕获的模型超时仍记录为降级，不泄露错误原文或密钥", async (t) => {
  const dir = directory(t);
  await withProcessTrace(
    "strategy",
    async () => {
      try {
        await traceStage("model", async () => {
          throw Object.assign(new Error("timeout private-token and document"), {
            name: "TimeoutError",
          });
        });
      } catch {
        /* 业务保留部分结果 */
      }
      return Response.json({ ok: true });
    },
    options(dir),
  );
  const events = readEvents(dir);
  assert.equal(events.at(-1).status, "degraded");
  assert.equal(
    events.find((event) => event.event === "stage.end").reason,
    "timeout",
  );
  assert.ok(!JSON.stringify(events).includes("private-token"));
});
test("关键词请求记录时限和超时范围，日志不记录业务内容", async (t) => {
  const dir = directory(t);
  await withProcessTrace("strategy", async () => {
    try {
      await traceStage("strategy.keyword_model_request", async () => {
        throw Object.assign(new Error("PRIVATE MATERIAL"), { name: "TimeoutError", deadlineScope: "overall" });
      }, { timeoutMs: 60000, inputCharacters: 3000, promptJson: 1 });
    } catch {}
    return Response.json({ error: "timeout" }, { status: 503 });
  }, options(dir));
  const events = readEvents(dir);
  const started = events.find((event) => event.stage === "strategy.keyword_model_request" && event.event === "stage.start");
  const ended = events.find((event) => event.stage === "strategy.keyword_model_request" && event.event === "stage.end");
  assert.equal(started.timeoutMs, 60000);
  assert.equal(started.inputCharacters, 3000);
  assert.equal(started.promptJson, 1);
  assert.equal(ended.deadlineScope, "overall");
  assert.equal(ended.reason, "timeout");
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE MATERIAL/);
});
test("网关504记录为超时，但不伪装成应用本地计时器触发", async (t) => {
  const dir = directory(t);
  await withProcessTrace("strategy", async () => {
    try {
      await traceStage("model", async () => {
        throw Object.assign(new Error("gateway error"), { name: "APIError", status: 504 });
      });
    } catch {}
    return Response.json({ error: "timeout" }, { status: 503 });
  }, options(dir));
  const ended = readEvents(dir).find((event) => event.stage === "model" && event.event === "stage.end");
  assert.equal(ended.reason, "timeout");
  assert.equal(ended.httpStatus, 504);
  assert.equal(ended.deadlineScope, undefined);
});
test("返回业务错误或抛出异常都保留失败结束事件，关闭追踪时不写文件", async (t) => {
  const dir = directory(t);
  await withProcessTrace(
    "invalid",
    async () => {
      recordProcessError(
        "input",
        Object.assign(new Error("secret"), { name: "ZodError" }),
      );
      return Response.json({ error: "invalid" }, { status: 400 });
    },
    options(dir),
  );
  await assert.rejects(
    withProcessTrace(
      "throw",
      async () => {
        throw new Error("secret");
      },
      options(dir),
    ),
    /secret/,
  );
  const events = readEvents(dir);
  assert.equal(
    events.filter(
      (event) => event.event === "request.end" && event.status === "failed",
    ).length,
    2,
  );
  const before = events.length;
  const response = await withProcessTrace(
    "disabled",
    async () => Response.json({ ok: true }),
    { ...options(dir), enabled: false },
  );
  assert.equal(response.headers.get("X-Process-Trace-Id"), null);
  assert.equal(readEvents(dir).length, before);
});
test("日志目录不可写不会阻断请求或更改业务结果", async (t) => {
  const dir = directory(t);
  const file = path.join(dir, "file");
  fs.writeFileSync(file, "not a directory");
  const response = await withProcessTrace(
    "write-error",
    async () => Response.json({ ok: true }),
    options(file),
  );
  assert.equal(response.status, 200);
});
