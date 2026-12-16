require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function route(items) {
  const calls = [];
  const exports = {};
  const service = require("../../src/modules/patents/server/services/parse/service.ts");
  const modules = {
    "@/infrastructure/operations/cancellation": {
      cancellableRequest: (_request, _owner, action) => action(),
    },
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "owner",
    },
    "@/modules/patent-search/server/services/patent-search/service": {
      searchPatents: async (params) => {
        calls.push({ search: params });
        return { items };
      },
    },
    "@/modules/patents/server/repository": {
      getPatentComparisonMaterials: async () =>
        new Map(
          items.map((item) => [
            item.id,
            {
              claims: JSON.stringify(["权利要求中的技术特征".repeat(10)]),
              description: "说明书内容".repeat(20),
              drawings: "图1为结构示意图",
            },
          ]),
        ),
    },
    "@/modules/patents/server/services/parse/service": {
      ...service,
      parsePatentContent: async (input) => {
        calls.push({ input });
        return { result: {}, meta: {} };
      },
      summarizePatentAnalyses: async () => ({ overview: "汇总" }),
    },
  };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync("app/api/patent/parse/numbers/route.ts", "utf8"),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    {
      exports,
      require: (name) => modules[name] || require(name),
      Request,
      Response,
      process,
      console,
    },
  );
  return {
    calls,
    post: (numbers) =>
      exports.POST(
        new Request("http://localhost/api/patent/parse/numbers", {
          method: "POST",
          body: JSON.stringify({ numbers }),
        }),
      ),
  };
}

const patent = {
  id: "test-id",
  docNumber: "CN224582269",
  kind: "U",
  title: "测试专利",
  abstract: "数据库摘要",
  appDate: "2025-01-01",
  pubDate: "2026-01-01",
  applicant: "申请人",
  ipcCodes: ["B60L"],
};

test("按公开号精确查询，使用数据库正文解析且重复号码只解析一次", async () => {
  const api = route([patent]);
  const response = await api.post(["224582269U", "cn224582269u", "CN224582269U"]);
  assert.equal(response.status, 200);
  const { analyses } = (await response.json()).data;
  assert.equal(analyses.length, 1);
  assert.equal(analyses[0].fileName, "CN224582269U · 测试专利");
  assert.equal(api.calls.filter(call => call.search).length, 1);
  assert.equal(api.calls[0].search.docNumber, "CN224582269U");
  const input = api.calls.find((call) => call.input).input;
  assert.match(input.bibliographicData, /公开文献号：CN224582269U/);
  assert.match(input.claims, /权利要求中的技术特征/);
  assert.match(input.description, /说明书内容/);
  assert.equal(input.drawings, "图1为结构示意图");
  assert.equal(input.abstract, "数据库摘要");
});

test("格式错误、未收录和版本歧义均在模型调用前拒绝", async () => {
  const invalid = route([patent]);
  assert.equal((await invalid.post(["invalid"])).status, 400);
  assert.equal(invalid.calls.length, 0);
  const missing = route([]);
  assert.equal((await missing.post(["CN224582269U"])).status, 404);
  const ambiguous = route([patent, { ...patent, id: "other", kind: "B" }]);
  assert.equal((await ambiguous.post(["CN224582269"])).status, 409);
  assert(!ambiguous.calls.some((call) => call.input));
});
