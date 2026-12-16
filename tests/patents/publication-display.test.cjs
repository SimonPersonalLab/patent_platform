require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const {
  formatPublicationNumber,
  createPublicationTextFormatter,
  parsePatentNumber,
  patentNumberForAnalysis,
} = require("@/modules/patents/domain/patent-number");
const {
  formatPatentPublicationNumber,
} = require("@/modules/report/domain/comparison-summary");
const { documentNumber } = require("@/modules/patents/server/export/model");

test("公开号在页面、报告和专利导出中一致，只补缺少的部分", () => {
  for (const [docNumber, kind, country, expected] of [
    ["224582269", "U", "", "CN224582269U"],
    ["224582269u", "U", "CN", "CN224582269U"],
    ["cn 107834116", " b ", "", "CN107834116B"],
    ["CN107834116A", "B", "CN", "CN107834116A"],
    ["1234567", "A1", "", "CN1234567A1"],
    ["12345678", "", "", "CN12345678"],
    ["123456789", "未知", "", "CN123456789"],
    ["US12345678B2", "B", "CN", "US12345678B2"],
    ["12345678", "B2", "us", "US12345678B2"],
    ["202611199517.0", "A", "CN", "202611199517.0"],
  ]) {
    const patent = { docNumber, kind, country };
    assert.equal(formatPublicationNumber(patent), expected);
    assert.equal(formatPatentPublicationNumber(patent), expected);
    assert.equal(documentNumber(country, docNumber, kind), expected);
    assert.equal(
      formatPublicationNumber({ ...patent, docNumber: expected }),
      expected,
    );
  }
  assert.equal(formatPublicationNumber({ docNumber: null, kind: "A" }), "");
  assert.equal(
    formatPatentPublicationNumber({ docNumber: "用户上传：示例.pdf" }),
    "公开号未提供",
  );
  assert.equal(parsePatentNumber("224582269").normalized, "224582269");
  assert.equal(patentNumberForAnalysis("US12345678B2"), null);
});

test("查看详情与检索式历史中的分字段公开号渲染为同一号码", async (t) => {
  const search = require("@/modules/patent-search/server/services/patent-search/service");
  const repository = require("@/modules/patents/server/repository");
  const Detail =
    require("@/modules/patents/components/patent-detail-page").default;
  const {
    PatentSearchResults,
  } = require("@/modules/patent-search/components/patent-search-results");
  const item = {
    id: "p1",
    title: "测试专利",
    docNumber: "224582269",
    kind: "U",
    abstract: "摘要",
    ipcCodes: [],
  };
  t.mock.method(search, "searchPatents", async () => ({ items: [item] }));
  t.mock.method(repository, "getPatentImages", async () => []);
  t.mock.method(
    repository,
    "getPatentComparisonMaterials",
    async () => new Map(),
  );
  const detail = await Detail({ params: { id: item.id }, searchParams: {} });
  assert.match(renderToStaticMarkup(detail), /公开号：CN224582269U</);
  const results = React.createElement(PatentSearchResults, {
    results: [{ ...item, publicationNumber: item.docNumber }],
  });
  assert.match(renderToStaticMarkup(results), />CN224582269U</);
});

test("问答只补齐已引用的公开号，同号多版本不猜测后缀", () => {
  const format = createPublicationTextFormatter([
    { docNumber: "224582269", kind: "U" },
    { docNumber: "107834116", kind: "A" },
    { docNumber: "107834116", kind: "B" },
  ]);
  assert.equal(
    format("224582269 和 CN224582269"),
    "CN224582269U 和 CN224582269U",
  );
  assert.equal(format("107834116、107834116B"), "CN107834116、CN107834116B");
  assert.equal(format("CN 107834116 B"), "CN107834116B");
  const untouched = "20260101、US224582269、224582269.0、0.224582269、123456789";
  assert.equal(format(untouched), untouched);
});
