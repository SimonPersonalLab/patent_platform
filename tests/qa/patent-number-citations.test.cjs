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
  parsePatentNumber,
  extractPatentNumber,
} = require("../../src/modules/patents/domain/patent-number.ts");
const {
  qaPatentQuerySchema,
  requiresPatentLookup,
} = require("../../src/modules/qa/server/rag/patent-qa.ts");
const { remarkCitationSuperscript } = require("../../src/shared/markdown/citations.ts");

test("截图中的纯数字号码可直接查询，无需会话记忆，不猜测文献后缀", () => {
  for (const number of [
    "117872165",
    "CN117872165",
    "CN117872165B",
    "117872165B",
  ]) {
    assert.equal(
      qaPatentQuerySchema.parse({ docNumber: number }).docNumber,
      number,
    );
    assert.equal(parsePatentNumber(number).digits, "117872165");
  }
  assert.equal(
    qaPatentQuerySchema.parse({ docNumber: 117872165 }).docNumber,
    "117872165",
  );
  assert.equal(parsePatentNumber("117872165").kind, undefined);
  assert.equal(parsePatentNumber("CN117872165A").kind, "A");
  assert.ok(parsePatentNumber("117872165").variants.includes("CN117872165B1"));
  assert.equal(
    extractPatentNumber("请解释专利117872165的技术方案。"),
    "117872165",
  );
  assert.equal(requiresPatentLookup("请解释专利117872165的技术方案。"), true);
  assert.equal(extractPatentNumber("比较专利117872165与117691095"), undefined);
  assert.equal(extractPatentNumber("容量为117872165"), undefined);
  assert.equal(parsePatentNumber("117872165%"), null);
});

test("文献引用渲染上标，保留表格、代码及链接内容", async () => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const Markdown = (await import("react-markdown")).default;
  const gfm = (await import("remark-gfm")).default;
  const text =
    "技术方案[专利1]。另见[1]、[发明2]和[1,2]。年份[2024]。\n\n| 对比 | 内容 |\n|---|---|\n| 技术 | 方法[文献3] |\n\n`[专利4]`\n\n```text\n[专利5]\n```\n\n[1](https://example.com)";
  const html = renderToStaticMarkup(
    React.createElement(Markdown, {
      remarkPlugins: [gfm, remarkCitationSuperscript],
      children: text,
    }),
  );
  assert.equal((html.match(/<sup\b/g) || []).length, 5);
  assert.match(html, /<sup[^>]*>\[专利1\]<\/sup>/);
  assert.match(html, /<table>/);
  assert.match(html, /<code>\[专利4\]<\/code>/);
  assert.match(html, /<a href="https:\/\/example.com">1<\/a>/);
  assert.match(html, /年份\[2024\]/);
});

test("号码查询使用参数化候选数组，显式版本后缀保留筛选条件", async () => {
  const { Pool } = require("pg");
  const {
    searchPatents,
  } = require("../../src/modules/patent-search/server/services/patent-search/service.ts");
  const original = Pool.prototype.connect;
  const queries = [];
  Pool.prototype.connect = async () => ({
    query: async (sql, values) => {
      queries.push({ sql, values });
      return { rows: [] };
    },
    release() {},
  });
  try {
    await searchPatents({
      docNumber: "117872165",
      includeTotal: false,
      boundedRecall: true,
    });
    assert.match(queries[0].sql, /p\.doc_number = ANY/);
    assert.ok(queries[0].values[0].includes("117872165"));
    assert.doesNotMatch(queries[0].sql, /p\.kind LIKE/);
    await searchPatents({
      docNumber: "CN117872165B",
      includeTotal: false,
      boundedRecall: true,
    });
    assert.match(queries[1].sql, /p\.kind LIKE/);
    assert.equal(queries[1].values[1], "B%");
    await searchPatents({
      keywords: ["电池检测", "检测方法", "电池测试"],
      keywordMatch: "any",
      requiredKeywords: ["电池"],
      includeTotal: false,
      boundedRecall: true,
    });
    assert.match(queries[2].sql, /ILIKE ANY/);
    assert.ok(queries[2].values.includes("%电池%"));
    assert.match(queries[2].sql, /AND \(p\.title ILIKE/);
  } finally {
    Pool.prototype.connect = original;
  }
});

test("正文用UUID原类型索引定位，禁止把主键转成文本后扫描", async () => {
  const { Pool } = require("pg");
  const {
    getPatentComparisonMaterials,
  } = require("../../src/modules/patents/server/repository.ts");
  const original = Pool.prototype.connect;
  const queries = [];
  Pool.prototype.connect = async () => ({
    query: async (sql, values) => {
      queries.push({ sql, values });
      return {
        rows: sql.includes("information_schema")
          ? [{ column_name: "claims" }, { column_name: "description" }]
          : [],
      };
    },
    release() {},
  });
  try {
    const ids = [
      "049bd170-4805-498d-9715-577f20f0a04e",
      "f6cf4bdd-2929-484c-84f4-7cb06684388c",
    ];
    await getPatentComparisonMaterials(ids);
    assert.match(queries[1].sql, /p\.id = ANY\(\$1::uuid\[\]\)/);
    assert.doesNotMatch(queries[1].sql, /p\.id::text/);
    assert.deepEqual(queries[1].values, [ids]);
    await getPatentComparisonMaterials(ids, undefined, ["claims"]);
    assert.match(queries[3].sql, /p\."claims"/);
    assert.doesNotMatch(queries[3].sql, /p\."description"|p\."drawings"/);
  } finally {
    Pool.prototype.connect = original;
  }
});
