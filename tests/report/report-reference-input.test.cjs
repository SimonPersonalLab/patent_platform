require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { publicationIssue, splitPublicationNumbers, fileIssue, referenceHeaderIssue } = require("../../src/modules/report/domain/reference-input.ts");
const { lookupPublications } = require("../../src/modules/report/server/direct-report.ts");
const { parseUploadedPatentFile, splitUploadedPatentText } = require("../../src/modules/patents/server/services/uploaded-patent/service.ts");

test("公开号规范化、校验、查重和查库结果", async () => {
  const values = splitPublicationNumbers(" ｃｎ２１０５７６０４０ｕ，\nCN210778873U ");
  assert.deepEqual(values, ["CN210576040U", "CN210778873U"]);
  assert.equal(publicationIssue(values), null);
  for (const bad of ["CN", "CN123U", "CN210A34567", "210576040U", "CN1234567890123"]) {
    assert.match(publicationIssue([bad]), /格式/);
  }
  assert.equal(publicationIssue(values, Array.from({ length: 10 }, (_, i) => ({ docNumber: String(210576100 + i), kind: "U" }))), null);
  assert.match(publicationIssue(values, [{ docNumber: "210576040", kind: "U" }]), /重复/);
  assert.match(publicationIssue([...values, values[0]]), /重复/);
  const item = { docNumber: "210576040", kind: "U", title: "电池盖", pubDate: "2020-05-19" };
  const response = await lookupPublications([values[0]], async ({ docNumber }) => {
    assert.equal(docNumber, values[0]);
    return { items: [{ ...item, id: "id", abstract: "正文" }] };
  });
  assert.deepEqual(response, [item]);
  await assert.rejects(lookupPublications(values, async () => ({ items: [] })), /未找到/);
  await assert.rejects(lookupPublications(values, async () => ({ items: [item, item] })), /多个版本/);
});

test("对比文献大小、格式与签名校验，识别专利名称和文献号", async () => {
  assert.match(fileIssue({ name: "a.pdf", size: 0 }), /为空/);
  assert.match(fileIssue({ name: "a.pdf", size: 10485761 }), /10 MB/);
  assert.match(fileIssue({ name: "a.png", size: 100 }), /仅支持/);
  assert.equal(fileIssue({ name: "a.PDF", size: 10485760 }), null);
  for (const [name, header] of [["a.pdf", "%PDF-1.7"], ["a.docx", "PK\x03\x04"], ["a.doc", "{\\rtf"], ["a.txt", "电池检测电路"]]) {
    assert.equal(referenceHeaderIssue(name, Buffer.from(header)), null);
  }
  assert.match(referenceHeaderIssue("a.txt", Buffer.from("%PDF-1.4")), /不符/);
  assert.match(referenceHeaderIssue("a.pdf", Buffer.from("内容")), /不符/);
  assert.equal(splitUploadedPatentText("CN210778873U-动力电池储能装置及新能源汽车.pdf", "(19)国家知识产权局\n说明书\n电池储能装置").title, "动力电池储能装置及新能源汽车");
  const parsed = await parseUploadedPatentFile({
    id: "fa463021-0eac-4f86-a702-cc34047d4999", fileName: "CN210778873U_专利.txt",
    buffer: Buffer.from("(19)国家知识产权局\n(54)实用新型名称\n动力电池储能装置\n说明书\n电池储能装置"),
  });
  assert.equal(parsed.title, "动力电池储能装置");
  assert.equal(parsed.docNumber, "CN210778873U");
});
