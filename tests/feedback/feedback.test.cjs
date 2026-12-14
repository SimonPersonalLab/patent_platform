require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, resolver = require) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: resolver, TextEncoder, Buffer, Request, URL, console });
  return exports;
}
const validation = load("src/modules/feedback/contracts.ts");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZQAAAABJRU5ErkJggg==", "base64");

function api(fail = false) {
  const writes = [];
  const route = load("src/modules/feedback/server/http.ts", (name) => {
    if (name === "next/server") return { NextResponse: { json: (body, options) => Response.json(body, options) } };
    if (name === "@/modules/feedback/contracts") return validation;
    if (name.includes("anonymous-session")) return { getAnonymousResourceId: async () => "anonymous-test" };
    if (name.endsWith("/mastra-store")) return {
      ensureMastraStore: async () => {},
      mastraStore: { db: { none: async (...args) => { if (fail) throw new Error("offline"); writes.push(args); } } },
    };
    return require(name);
  });
  return { writes, post: route.submitFeedback };
}
function request(images = [], fields = {}, origin = "http://localhost") {
  const form = new FormData();
  for (const [key, value] of Object.entries({ category: "bug", content: "测试截图与反馈一起保存", page: "/qa", module: "通用问答", ...fields })) form.set(key, value);
  for (const image of images) form.append("images", image);
  return new Request("http://localhost/api/feedback", { method: "POST", headers: { origin }, body: form });
}

test("text and screenshot are written atomically; submitted contact is not collected", async () => {
  const { post, writes } = api();
  const response = await post(request([new File([png], "screen.png", { type: "image/png" })], { contact: "not-collected" }));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).imageCount, 1);
  assert.equal(writes.length, 2);
  assert.match(writes[1][0], /WITH saved AS/);
  assert.doesNotMatch(writes[1][0], /contact/);
  const images = JSON.parse(writes[1][1][6]);
  assert.equal(images[0].data, png.toString("base64"));
  assert.equal(images[0].mime, "image/png");
});

test("text-only feedback is supported", async () => {
  const { post, writes } = api();
  assert.equal((await post(request())).status, 201);
  assert.equal(writes[1][1][6], "[]");
});

test("same-origin checks use the browser Host when Next normalizes its internal URL", async () => {
  const { post } = api();
  const original = request();
  const form = await original.formData();
  const response = await post(new Request("http://localhost:33101/api/feedback", {
    method: "POST", headers: { host: "127.0.0.1:33101", origin: "http://127.0.0.1:33101" }, body: form,
  }));
  assert.equal(response.status, 201);
});

test("invalid images, excess attachments, and invalid descriptions never write data", async () => {
  for (const req of [
    request([new File(["not a png"], "fake.png", { type: "image/png" })]),
    request([new File([png.subarray(0, 24)], "header-only.png", { type: "image/png" })]),
    request([new File([png.subarray(0, 45)], "truncated.png", { type: "image/png" })]),
    request(Array.from({ length: 4 }, () => new File([png], "screen.png", { type: "image/png" }))),
    request([new File([png], "screen.jpg", { type: "image/jpeg" })]),
    request([new File([new Uint8Array(validation.MAX_FEEDBACK_IMAGE_BYTES + 1)], "large.png", { type: "image/png" })]),
    request([], { content: "  " }),
    request([], { page: "/qa?secret=value" }),
  ]) {
    const { post, writes } = api();
    assert.equal((await post(req)).status, 400);
    assert.equal(writes.length, 0);
  }
});

test("cross-origin and oversized requests are rejected", async () => {
  const { post, writes } = api();
  assert.equal((await post(request([], {}, "http://other"))).status, 403);
  assert.equal((await post(new Request("http://localhost/api/feedback", {
    method: "POST", headers: { "content-length": String(validation.MAX_FEEDBACK_REQUEST_BYTES + 1) }, body: "x",
  }))).status, 413);
  const chunks = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(validation.MAX_FEEDBACK_REQUEST_BYTES + 1)); controller.close();
  } });
  assert.equal((await post(new Request("http://localhost/api/feedback", { method: "POST", body: chunks, duplex: "half" }))).status, 413);
  assert.equal(writes.length, 0);
});
