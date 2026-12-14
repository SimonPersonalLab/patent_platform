require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

function load(history = {}) {
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync("src/modules/patent-search/client/navigation.ts", "utf8"),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    { exports, URLSearchParams, window: { history } },
  );
  return exports;
}

test("详情返回检索会话及原页码，来源不能落到问答首页或外站", () => {
  const { patentSearchReturnHref } = load();
  for (const source of [
    undefined,
    "patent-search",
    "/qa",
    "https://example.com",
  ])
    assert.equal(
      patentSearchReturnHref("search-id", 3, source),
      "/patent-search?conversationId=search-id&searchPage=3",
    );
});

test("异常页码不会写入返回地址，会话参数不能注入其他参数", () => {
  const { patentSearchReturnHref } = load();
  for (const page of [0, -1, 1.5, "01", "2&mode=qa", 1000000]) {
    const url = new URL(
      patentSearchReturnHref("id&mode=qa", page),
      "http://localhost",
    );
    assert.equal(url.searchParams.get("conversationId"), "id&mode=qa");
    assert.equal(url.searchParams.has("mode"), false);
    assert.equal(url.searchParams.has("searchPage"), false);
  }
});

test("检索式来源保留检索式会话，没有会话时回检索工作台", () => {
  const { patentSearchReturnHref } = load();
  assert.equal(
    patentSearchReturnHref("formula-id", 3, "patent-search-formula"),
    "/patent-search-formula?conversationId=formula-id",
  );
  assert.equal(patentSearchReturnHref(null, 3), "/patent-search");
});

test("进入详情前替换原历史位置并保留路由状态，不增加中间首页条目", () => {
  const state = { __NA: true, tree: ["original-route"] };
  const calls = [];
  const history = {
    state,
    replaceState: (...args) => calls.push(args),
    pushState: () => assert.fail("不能新增中间历史条目"),
  };
  load(history).rememberPatentSearchLocation("search-id", 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], state);
  assert.equal(
    calls[0][2],
    "/patent-search?conversationId=search-id&searchPage=3",
  );
});

test("报告专利详情携带报告会话，返回按钮和浏览器后退都恢复报告结果", () => {
  const calls = [];
  const history = { state: { report: true }, replaceState: (...args) => calls.push(args) };
  const navigation = load(history);
  const href = new URL(navigation.patentReportDetailHref("patent/with space", "report&id=1"), "http://localhost");
  assert.equal(href.pathname, "/patents/patent%2Fwith%20space");
  assert.equal(href.searchParams.get("returnTo"), "patent-report");
  assert.equal(href.searchParams.get("conversationId"), "report&id=1");
  assert.equal(navigation.patentSearchReturnHref("report-id", undefined, "patent-report"), "/report?conversationId=report-id");
  navigation.rememberPatentReportLocation("report-id");
  assert.equal(calls[0][2], "/report?conversationId=report-id");
  assert.equal(calls[0][0], history.state);
});
