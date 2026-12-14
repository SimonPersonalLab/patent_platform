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
  dateOnlySearchRequest,
} = require("../../src/modules/patent-search/domain/request-policy.ts");
const {
  searchHistoryProcessor,
} = require("../../src/modules/patent-search/client/history.ts");
test("带主题的2026年前条件只限定上界，不擅自加入起始年份", () => {
  const {
    explicitSearchYearBounds,
  } = require("../../src/modules/patent-search/domain/request-policy.ts");
  assert.deepEqual(
    explicitSearchYearBounds("2026年以前的发明专利，主题为电池容量检测方法"),
    { dateTo: "2025-12-31" },
  );
  assert.equal(explicitSearchYearBounds("CN202611199517专利"), null);
  assert.equal(explicitSearchYearBounds("2026年6月的电池专利"), null);
});

test("2026年前与截至2026年采用不同的日期边界", () => {
  for (const text of [
    "2026年前的专利",
    "请检索2026年以前公开的专利",
    "查找2026年之前的专利",
  ])
    assert.deepEqual(dateOnlySearchRequest(text), { dateTo: "2025-12-31" });
  assert.deepEqual(dateOnlySearchRequest("截至2026年的专利"), {
    dateTo: "2026-12-31",
  });
  assert.deepEqual(dateOnlySearchRequest("2026年及以前的专利"), {
    dateTo: "2026-12-31",
  });
  assert.deepEqual(dateOnlySearchRequest("2026年的专利"), {
    dateFrom: "2026-01-01",
    dateTo: "2026-12-31",
  });
});
test("带技术主题的请求不能被误判成纯日期请求", () => {
  assert.equal(dateOnlySearchRequest("2026年前的固态电池专利"), null);
  assert.equal(dateOnlySearchRequest("电池散热"), null);
});

test("明确申请日的年份写入申请日字段，不与公开日混用", () => {
  const {
    explicitSearchYearBounds,
  } = require("../../src/modules/patent-search/domain/request-policy.ts");
  for (const request of ["申请日2026年前的专利", "2026年以前申请的专利"])
    assert.deepEqual(dateOnlySearchRequest(request), {
      appDateFrom: undefined,
      appDateTo: "2025-12-31",
    });
  assert.deepEqual(explicitSearchYearBounds("2026年前申请的电池散热专利"), {
    appDateFrom: undefined,
    appDateTo: "2025-12-31",
  });
  assert.equal(
    explicitSearchYearBounds("申请日2020年，公开日2022年的电池专利"),
    null,
  );
});
test("新需求不读上一轮技术主题，当前轮工具结果和系统规则保留", () => {
  const prompt = [
    { role: "system", content: "规则" },
    { role: "user", content: "液态电池" },
    { role: "assistant", content: "液态电池H01M" },
    { role: "tool", content: "旧IPC" },
    { role: "user", content: "2026年前的专利" },
    { role: "tool", content: "当前工具结果" },
  ];
  assert.deepEqual(
    searchHistoryProcessor.processLLMRequest({ prompt }).prompt,
    [prompt[0], prompt[4], prompt[5]],
  );
  assert.equal(prompt.length, 6);
});
