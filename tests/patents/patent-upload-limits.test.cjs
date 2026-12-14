require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const { MAX_PATENT_UPLOAD_BYTES, MAX_PATENT_MULTIPART_BYTES } = require("../../src/modules/patents/contracts/upload-limits.ts");

function route() {
  let parsed = 0;
  const exports = {};
  const modules = {
    "@/infrastructure/operations/cancellation": { cancellableRequest: async (_request, _owner, action) => action() },
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/patents/contracts/upload-limits": { MAX_PATENT_UPLOAD_BYTES, MAX_PATENT_MULTIPART_BYTES },
    "@/modules/patents/server/services/parse/service": {
      patentParseRequestSchema: { parse: (value) => value },
      PatentModelResponseError: class extends Error {},
      parsePatentContent: async () => { parsed++; return { result: {}, meta: {} }; },
      summarizePatentAnalyses: async () => ({}),
    },
    "@/modules/disclosure/server/material-parser": {
      extractDisclosureMaterial: async () => "测试文献内容".repeat(20),
      extractDocxImages: () => [],
      extractPdfPatentMaterial: async () => ({ text: "测试文献内容".repeat(20), visualInputs: [] }),
    },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync("app/api/patent/parse/files/route.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name) => modules[name] || require(name), Request, Response, File, Buffer, TransformStream, console });
  return { post: exports.POST, parsed: () => parsed };
}

function formRequest(files) {
  const form = new FormData();
  for (const [name, bytes] of files) form.append("files", new File([bytes], name));
  return new Request("http://localhost/api/patent/parse/files", { method: "POST", body: form });
}

test("现场样例远小于上限，可通过上传校验", async () => {
  const sample = fs.readFileSync("专利交底书上传测试材料.docx");
  assert(sample.length <= 10 * 1024 * 1024);
  const api = route();
  const response = await api.post(formRequest([["样例.docx", sample]]));
  assert.equal(response.status, 200);
  assert.equal(api.parsed(), 1);
});

test("Next.js 包装的请求通过公开属性读取，不跨 Request 实现克隆私有状态", async () => {
  const source = formRequest([["样例.pdf", Buffer.from("pdf fixture")]]);
  // 模拟框架传入的 Request 包装对象，仅开放标准公开属性。
  const wrapped = {
    url: source.url,
    method: source.method,
    headers: source.headers,
    signal: source.signal,
    body: source.body,
  };
  const api = route();
  const response = await api.post(wrapped);
  assert.equal(response.status, 200);
  assert.equal(api.parsed(), 1);
});

test("超过 20 MiB 的单个文件和文件总量均在解析前拒绝", async () => {
  const api = route();
  const boundary = await api.post(formRequest([["上限.docx", Buffer.alloc(MAX_PATENT_UPLOAD_BYTES)]]));
  assert.equal(boundary.status, 200);
  assert.equal(api.parsed(), 1);
  const single = await api.post(formRequest([["大文件.docx", Buffer.alloc(MAX_PATENT_UPLOAD_BYTES + 1)]]));
  assert.equal(single.status, 413);
  assert.match((await single.json()).error, /单个文件不得超过 20MB/);
  const half = Buffer.alloc(10 * 1024 * 1024 + 1);
  const total = await api.post(formRequest([["一.docx", half], ["二.docx", half]]));
  assert.equal(total.status, 413);
  assert.match((await total.json()).error, /合计不得超过 20MB/);
  assert.equal(api.parsed(), 1);
});

test("缺少或伪造 Content-Length 也按实际读取字节限制 multipart", async () => {
  for (const forged of [false, true]) {
    let index = 0;
    const chunks = [Buffer.from('--boundary\r\nContent-Disposition: form-data; name="files"; filename="a.docx"\r\nContent-Type: application/octet-stream\r\n\r\n')];
    const stream = new ReadableStream({ pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else if (index++ < 24) controller.enqueue(new Uint8Array(1024 * 1024));
      else controller.close();
    } });
    const request = new Request("http://localhost/api/patent/parse/files", {
      method: "POST", body: stream, duplex: "half",
      headers: { "content-type": "multipart/form-data; boundary=boundary", ...(forged ? { "content-length": "1" } : {}) },
    });
    const api = route();
    const response = await api.post(request);
    assert.equal(response.status, 413);
    assert.equal(api.parsed(), 0);
  }
});
