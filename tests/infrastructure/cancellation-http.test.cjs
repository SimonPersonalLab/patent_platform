require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const cancellation = require("../../src/infrastructure/operations/cancellation.ts");
const {
  operationFetch,
} = require("../../src/infrastructure/operations/fetch.ts");
const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${server.address().port}`),
    ),
  );
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
test(
  "真实HTTP：取消接口关闭正在等待的模型连接、保留原文，新操作可正常完成",
  { timeout: 10000 },
  async () => {
    let started, closed;
    const ready = new Promise((resolve) => {
        started = resolve;
      }),
      disconnected = new Promise((resolve) => {
        closed = resolve;
      });
    let cleanups = 0,
      commits = 0;
    const model = http.createServer((req, res) => {
      if (req.url === "/fast") {
        res.end("done");
        return;
      }
      res.on("close", closed);
      started();
    });
    const modelUrl = await listen(model);
    const context = {
      exports: {},
      Response,
      require(name) {
        if (name === "zod") return require("zod");
        if (name.includes("anonymous-session"))
          return { getAnonymousResourceId: async () => "http-test-owner" };
        if (name.includes("operations/cancellation")) return cancellation;
        throw new Error(name);
      },
    };
    vm.runInNewContext(
      ts.transpileModule(
        fs.readFileSync(
          "app/api/agent/operations/[id]/cancel/route.ts",
          "utf8",
        ),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
          },
        },
      ).outputText,
      context,
    );
    const app = http.createServer(async (req, res) => {
      try {
        let result;
        const request = new Request("http://localhost" + req.url, {
          method: req.method,
          headers: req.headers,
        });
        if (req.url.startsWith("/cancel/"))
          result = await context.exports.POST(request, {
            params: Promise.resolve({ id: req.url.split("/").at(-1) }),
          });
        else
          result = await cancellation.cancellableRequest(
            request,
            "http-test-owner",
            async () => {
              await cancellation.onOperationCancel(async () => {
                cleanups++;
              });
              const response = await operationFetch(
                modelUrl + (req.url === "/fast" ? "/fast" : "/slow"),
              );
              const value = await response.text();
              cancellation.assertOperationActive();
              commits++;
              return Response.json({ value });
            },
          );
        res.writeHead(result.status, { "content-type": "application/json" });
        res.end(await result.text());
      } catch (error) {
        res.writeHead(500);
        res.end(String(error));
      }
    });
    const url = await listen(app),
      id = crypto.randomUUID();
    try {
      const pending = fetch(url + "/slow", {
        method: "POST",
        headers: { "x-operation-id": id },
        signal: AbortSignal.timeout(5000),
      });
      await ready;
      const cancel = await fetch(url + "/cancel/" + id, {
        method: "POST",
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(cancel.status, 200);
      const result = await pending;
      assert.equal(result.status, 499);
      assert.equal((await result.json()).cancelled, true);
      await disconnected;
      assert.equal(cleanups, 1);
      assert.equal(commits, 0);
      const next = await fetch(url + "/fast", {
        method: "POST",
        headers: { "x-operation-id": crypto.randomUUID() },
        signal: AbortSignal.timeout(3000),
      });
      assert.equal(next.status, 200);
      assert.equal((await next.json()).value, "done");
      assert.equal(commits, 1);
    } finally {
      await cancellation.cancelOperation("http-test-owner", id);
      await close(app);
      await close(model);
    }
  },
);
