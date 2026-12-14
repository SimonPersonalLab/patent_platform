require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const {
  readLatestPatentSearchResult,
} = require("../../src/modules/patent-search/client/result-history.ts");
const result = (id) => ({
  items: [{ id }],
  strategy: { keywords: [id] },
  total: 1,
});

test("仅恢复当前快照，空结果正常替换旧结果", () => {
  assert.equal(readLatestPatentSearchResult(null), null);
  assert.equal(readLatestPatentSearchResult({}), null);
});
test("读取当前结果时移除旧 history，不恢复前一轮", () => {
  const value = { ...result("latest"), history: [{ result: result("old") }] };
  const snapshot = readLatestPatentSearchResult(value);
  assert.equal(snapshot.result.items[0].id, "latest");
  assert.equal(snapshot.result.history, undefined);
  assert.equal(value.history.length, 1);
});
test("零结果不能被历史中的非空结果覆盖", () => {
  const snapshot = readLatestPatentSearchResult({
    items: [],
    total: 0,
    history: [{ result: result("old") }],
  });
  assert.equal(snapshot.result.items.length, 0);
  assert.equal(snapshot.result.history, undefined);
});
test("旧的纯 history 格式只取最后一个有效结果，保留时间", () => {
  const snapshot = readLatestPatentSearchResult({
    history: [
      { result: result("old") },
      { searchedAt: "2026-10-22T00:00:00Z", result: result("latest") },
      { result: {} },
    ],
  });
  assert.equal(snapshot.result.items[0].id, "latest");
  assert.equal(snapshot.searchedAt, "2026-10-22T00:00:00Z");
});
test("当前时间和检索元数据保留，不附加任何历史数组", () => {
  const snapshot = readLatestPatentSearchResult({
    ...result("a"),
    searchedAt: "2026-10-22T01:00:00Z",
    retrieval: { vector: { status: "ready", count: 100 } },
  });
  assert.equal(snapshot.searchedAt, "2026-10-22T01:00:00Z");
  assert.equal(snapshot.result.retrieval.vector.count, 100);
  assert.equal(snapshot.result.history, undefined);
});
