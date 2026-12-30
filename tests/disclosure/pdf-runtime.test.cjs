require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

test("PDF 原生依赖缺失不阻断其他格式，且只公开可操作的错误提示", async t => {
  const load = Module._load;
  let attempts = 0;
  t.mock.method(Module, "_load", function (name, ...args) {
    if (name === "pdf-parse") {
      attempts++;
      throw new Error("Cannot load @napi-rs/canvas in local node_modules");
    }
    return load.call(this, name, ...args);
  });
  require("../../src/modules/disclosure/server/material-parser.ts");
  const { parseUploadedPatentFile } = require("../../src/modules/patents/server/services/uploaded-patent/service.ts");
  const input = { id: crypto.randomUUID(), fileName: "sample.txt", buffer: Buffer.from("一种电池温度控制装置，根据温差调节冷却流量。") };
  const before = await parseUploadedPatentFile(input);
  assert.equal(attempts, 0);
  const { createPdfParser, PdfRuntimeError } = require("../../src/modules/disclosure/server/pdf-parser.ts");
  await assert.rejects(createPdfParser(Buffer.from("%PDF-")), error => {
    assert.ok(error instanceof PdfRuntimeError);
    assert.match(error.message, /PDF 解析服务暂时不可用/);
    assert.doesNotMatch(error.message, /canvas|node_modules/);
    return true;
  });
  assert.equal(attempts, 1);
  assert.deepEqual(await parseUploadedPatentFile(input), before);
});
