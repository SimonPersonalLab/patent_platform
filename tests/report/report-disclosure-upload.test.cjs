require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateDisclosureUpload } = require("../../src/modules/report/domain/disclosure-upload.ts");

test("报告页面允许 DOC 与原有格式，并继续拒绝无效文件", () => {
  for (const name of ["交底书.doc", "交底书.DOC", "交底书.docx", "交底书.pdf", "交底书.txt"])
    assert.equal(validateDisclosureUpload({ name, size: 1024 }), null);
  assert.match(validateDisclosureUpload({ name: "文档.exe", size: 1 }), /DOC、DOCX/);
  assert.match(validateDisclosureUpload({ name: "空文件.doc", size: 0 }), /为空/);
  assert.match(validateDisclosureUpload({ name: "大文件.doc", size: 10 * 1024 * 1024 + 1 }), /10 MB/);
});
