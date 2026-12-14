require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const {
  parsePatentNumber,
} = require("../../src/modules/patents/domain/patent-number.ts");
const {
  patentSearchStrategySchema,
} = require("../../src/modules/patent-search/contracts/agent.ts");
const {
  publicationNumberOnlySearchRequest,
} = require("../../src/modules/patent-search/domain/request-policy.ts");
const {
  searchPatentVectors,
} = require("../../src/modules/patent-search/server/search/vector.ts");

const base = { topic: "公开号查询", keywords: [], ipcCodes: [] };
test("公开号可单独筛选，统一 CN/大小写/空格，拒绝申请号格式和模糊表达式", () => {
  for (const [raw, normalized] of [
    ["107834116", "107834116"],
    ["cn 107834116 b", "CN107834116B"],
    ["CN220652045U", "CN220652045U"],
  ])
    assert.equal(
      patentSearchStrategySchema.parse({ ...base, docNumber: raw }).docNumber,
      normalized,
    );
  for (const docNumber of [
    "107834*",
    "107834116 OR 107834117",
    "202611199517.0",
    "abc",
    "123",
  ])
    assert.equal(
      patentSearchStrategySchema.safeParse({ ...base, docNumber }).success,
      false,
    );
});

test("仅号码的自然语言输入不当作关键词或日期，带技术条件时交由完整策略处理", () => {
  for (const value of [
    "CN107834116B",
    "请查询公开号 CN107834116B",
    "查询107834116B的专利。",
  ])
    assert.equal(
      publicationNumberOnlySearchRequest(value),
      value.includes("CN") ? "CN107834116B" : "107834116B",
    );
  assert.equal(
    publicationNumberOnlySearchRequest("CN107834116B 的电池权利要求"),
    undefined,
  );
});

function service() {
  const calls = [];
  const exports = {};
  const client = {
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: 3 }] };
      if (/SELECT\s+p\.id,/.test(sql)) {
        const offset = params.at(-1);
        return {
          rows: (offset === 0 ? [1, 2] : [3]).map((id) => ({
            id: String(id),
            doc_number: "107834116",
            kind: "B",
          })),
        };
      }
      return { rows: [] };
    },
    release() {},
  };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync(
        "src/modules/patent-search/server/services/patent-search/service.ts",
        "utf8",
      ),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    {
      exports,
      require(name) {
        if (name === "../../../../patents/domain/patent-number")
          return { parsePatentNumber };
        if (name === "../../../domain/formula") return {};
        if (name === "../../../../../infrastructure/database/patent-store")
          return { getPatentPool: () => ({ connect: async () => client }) };
        if (name === "../../search/search")
          assert.fail("公开号查询不能访问 OpenSearch");
        return require(name);
      },
    },
  );
  return { ...exports, calls };
}

test("公开号用精确参数查询并保留后缀、申请人和日期，分页不标记为降级", async () => {
  const api = service();
  const params = {
    docNumber: "CN107834116B",
    applicant: "企业",
    appDateFrom: "2020-01-01",
    browseAll: true,
    searchScope: "all",
    limit: 2,
  };
  const first = await api.searchPatents(params);
  const query = api.calls.find((c) => /SELECT\s+p\.id,/.test(c.sql));
  assert.match(query.sql, /p\.doc_number = ANY\(\$1::text\[\]\)/);
  assert.doesNotMatch(query.sql, /p\.doc_number ILIKE/);
  assert.match(query.sql, /p\.kind LIKE \$2/);
  assert.match(query.sql, /pa\.name ILIKE \$3/);
  assert.match(query.sql, /p\.app_date >= \$4::text/);
  assert.ok(query.params[0].includes("107834116"));
  assert.equal(query.params[1], "B%");
  assert.equal(first.nextCursor, "pn:2");
  assert.equal(first.degraded, undefined);
  assert.equal(first.retrieval, undefined);
  assert.equal(first.paginatedAll, true);
  const next = await api.searchPatents({ ...params, cursor: first.nextCursor });
  assert.equal(next.offset, 2);
  assert.equal(next.items[0].id, "3");
  assert.equal(next.nextCursor, undefined);
});

test("公开号分页拒绝全文和降级游标，避免返回错误结果页", async () => {
  for (const cursor of [
    "pg:2",
    "encoded-opensearch-cursor",
    "pn:-1",
    "pn:2147483648",
  ]) {
    const api = service();
    await assert.rejects(
      api.searchPatents({ docNumber: "107834116", browseAll: true, cursor }),
      /分页游标无效/,
    );
    assert.equal(api.calls.length, 0);
  }
});

test("公开号查询即使附有关键词也跳过向量和 Embedding", async () => {
  const fail = async () => assert.fail("不应访问索引或 Embedding 服务");
  const result = await searchPatentVectors(
    { docNumber: "107834116", keywords: ["电池"] },
    { vectorEnabled: true },
    fail,
    fail,
  );
  assert.equal(result.status, "skipped");
  assert.deepEqual(result.ids, []);
});
