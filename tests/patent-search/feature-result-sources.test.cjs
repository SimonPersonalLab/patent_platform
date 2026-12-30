require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const React = require("react");
const { ResultSourceFilter } = require("../../src/modules/report/components/result-source-filter.tsx");
const { PatentSearchResults } = require("../../src/modules/patent-search/components/patent-search-results.tsx");

const id = "7620981c-24cd-4ed9-aeb0-6a439a1630ff";
const features = ["移动机器人", "激光雷达", "融合定位"].map((text, index) => ({
  id: "F" + (index + 1), text, importance: "CORE", isInnovation: true, synonyms: [],
}));
const routes = features.map(({ id, text }) => ({
  id: "route-" + id, featureId: id, purpose: "SEMANTIC", label: text, keywordMatch: "all",
  keywords: [text], ipcCodes: id === "F2" ? ["G01S"] : [], searchMode: id === "F2" ? "ipc" : "keywords",
}));
const hit = {
  id: "old", title: "机器人定位", applicant: "", publicationNumber: "CN123456789A", publicationDate: "", abstract: "",
};
const history = {
  fileName: "检索方案", keywords: ["移动机器人"], ipcList: [], formula: '("移动机器人")', selectedTemplate: "keywords-only",
  offset: 20, total: 101, results: [hit], pageCursors: { 20: "old-20", 40: "old-40" }, confirmed: true,
  featureSearch: {
    disclosure: {
      inventionName: "融合定位", technicalField: "", backgroundTechnology: "", technicalProblem: "",
      technicalSolution: "", beneficialEffects: "", keyTechnicalFeatures: [], searchKeywords: [], ipcSuggestions: [], sourceTextLength: 0,
    },
    retrievalPlan: { mode: "feature-semantic", features, routes }, warnings: [],
  },
};

// 执行页面本身的切换、翻页、保存与恢复逻辑。仅替换路由器、检索响应和会话数据库。
function setup(t) {
  const requests = [], saved = [];
  const responses = [];
  let current = history;
  const conversation = { id, type: "search_formula" };
  const request = async (path, init) => {
    if (path === "/api/agent/conversations/" + id) return Response.json({ conversation, searchResults: current });
    if (path === "/api/patent/search-formula-history") return post(new Request("http://localhost" + path, init));
    assert.equal(path, "/api/agent/patent-search-strategy");
    requests.push(JSON.parse(init.body));
    return responses.shift();
  };
  const operation = { begin: () => ({}), finish() {}, request };
  const mocks = {
    "next/navigation": { useRouter: () => ({}), useSearchParams: () => ({}) },
    "@/shared/hooks/use-cancellable-operation": { useCancellableOperation: () => operation, isOperationAbort: () => false },
    "@/modules/conversations/server/anonymous-session": { getAnonymousResourceId: async () => "owner" },
    "@/modules/conversations/server/service": {
      getConversation: async () => conversation,
      updateConversation: async (_, __, { searchResults }) => {
        saved.push(searchResults);
        current = searchResults;
        return conversation;
      },
    },
  };
  const load = Module._load;
  const mocked = t.mock.method(Module, "_load", function (name, ...args) {
    return mocks[name] ?? load.call(this, name, ...args);
  });
  // 每个用例重新绑定当前的请求和历史记录。
  delete require.cache[require.resolve("../../app/api/patent/search-formula-history/route.ts")];
  delete require.cache[require.resolve("../../src/modules/patent-search/components/search-formula-workflow.tsx")];
  const { POST: post } = require("../../app/api/patent/search-formula-history/route.ts");
  const { SearchFormulaWorkflow } = require("../../src/modules/patent-search/components/search-formula-workflow.tsx");
  mocked.mock.restore();
  const state = [];
  let index = 0, mounting = false;
  t.mock.method(React, "useState", initial => {
    const key = index++;
    if (!(key in state)) state[key] = initial;
    return [state[key], next => { state[key] = typeof next === "function" ? next(state[key]) : next; }];
  });
  t.mock.method(React, "useRef", current => ({ current }));
  t.mock.method(React, "useEffect", fn => { if (mounting) fn(); });
  const render = () => {
    index = 0;
    const nodes = [];
    function visit(element) {
      if (!React.isValidElement(element)) return;
      nodes.push(element);
      React.Children.forEach(element.props.children, visit);
    }
    visit(SearchFormulaWorkflow({ embedded: true, conversationId: id }));
    return {
      filter: nodes.find(node => node.type === ResultSourceFilter)?.props,
      results: nodes.find(node => node.type === PatentSearchResults)?.props.results,
      click: text => nodes.find(node => node.props.onClick && React.Children.toArray(node.props.children).includes(text)).props.onClick(),
    };
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reopen = async (snapshot = current) => {
    current = snapshot;
    state.length = 0;
    mounting = true;
    render();
    mounting = false;
    await settle();
  };
  async function search(action, routeIds, nextCursor) {
    responses.push(routeIds ? Response.json({
      items: [{ ...hit, id: "new", kind: "A", docNumber: "123456789", pubDate: "", retrievalRouteIds: routeIds }],
      total: 63, nextCursor,
    }) : Response.json({ error: "检索失败" }, { status: 502 }));
    action(render());
    await settle();
    return requests.at(-1);
  }
  return { render, search, saved, reopen, requests, settle, post };
}

test("旧版固定候选按精确来源筛选，清除后恢复多来源和全部候选，全程不请求新检索", async t => {
  const { render, reopen, requests, saved, settle } = setup(t);
  const candidates = [{ ...hit, retrievalRouteIds: ["route-F1", "route-F3"] },
    { ...hit, id: "second", retrievalRouteIds: ["route-F3"] }];
  await reopen({ ...history, results: candidates, total: 2, offset: 0, featureSearch: { ...history.featureSearch, candidates } });
  render().filter.onChange({ routeId: "route-F1" });
  await settle();
  assert.equal(render().results.length, 1);
  assert.deepEqual(saved.at(-1).featureSearch.resultFilter, { routeId: "route-F1" });
  assert.equal(saved.at(-1).total, 1);
  assert.equal(saved.at(-1).confirmed, false);
  await reopen();
  render().filter.onChange({});
  await settle();
  assert.deepEqual(render().results, candidates);
  assert.equal(saved.at(-1).total, 2);
  assert.equal(requests.length, 0);
});

test("独立检索式按来源重新检索全库，游标、筛选和命中来源随同一页保存和恢复", async t => {
  const { render, search, saved, reopen, requests, settle, post } = setup(t);
  await reopen();
  assert.deepEqual(render().filter.value, {});
  const method = { method: "keywords" };
  const first = await search(view => view.filter.onChange(method), ["route-F1", "route-F3"], "keywords-20");
  assert.deepEqual(first.routeIds, ["route-F1", "route-F3"]);
  assert.equal(first.cursor, undefined);
  assert.deepEqual(first.retrievalPlan.routes, routes);
  assert.equal(saved[0].offset, 0);
  assert.equal(saved[0].confirmed, false);
  assert.deepEqual(saved[0].pageCursors, { 20: "keywords-20" });
  assert.deepEqual(saved[0].featureSearch.resultFilter, method);
  assert.deepEqual(saved[0].results[0].retrievalRouteIds, ["route-F1", "route-F3"]);
  assert.equal(saved[0].results[0].publicationNumber, "CN123456789A");
  assert.equal(saved[0].formula, '(("移动机器人")) OR ((G01S)) OR (("融合定位"))');
  const next = await search(view => view.click("下一页"), ["route-F3"], "keywords-40");
  assert.deepEqual(next.routeIds, first.routeIds);
  assert.equal(next.cursor, "keywords-20");
  assert.equal(saved[1].offset, 20);
  await reopen();
  assert.deepEqual(render().filter.value, method);
  assert.deepEqual(render().results[0].retrievalRouteIds, ["route-F3"]);
  const failed = await search(view => view.filter.onChange({ routeId: "route-F2" }));
  assert.equal(failed.cursor, undefined);
  assert.deepEqual(failed.routeIds, ["route-F2"]);
  assert.deepEqual(render().filter.value, method);
  assert.equal(saved.length, 2);
  const following = await search(view => view.click("下一页"), ["route-F1"]);
  assert.equal(following.cursor, "keywords-40");
  const single = await search(view => view.filter.onChange({ featureId: "F2" }), ["route-F2"], "ipc-20");
  assert.deepEqual(single.routeIds, ["route-F2"]);
  assert.equal(single.cursor, undefined);
  assert.deepEqual(saved.at(-1).featureSearch.retrievalPlan.routes, routes);
  render().click("确认结果");
  assert.equal(render().filter.disabled, true);
  await settle();
  assert.equal(saved.at(-1).confirmed, true);
  assert.deepEqual(saved.at(-1).featureSearch.resultFilter, { featureId: "F2" });
  const inconsistent = { ...saved.at(-1), results: [{ ...hit, retrievalRouteIds: ["route-F1"] }] };
  const invalid = await post(new Request("http://localhost/api/patent/search-formula-history", {
    method: "POST", body: JSON.stringify(inconsistent),
  }));
  assert.equal(invalid.status, 400);
  const all = await search(view => view.filter.onChange({}), ["route-F1"], "all-20");
  assert.equal(all.routeIds, undefined);
  assert.equal(all.cursor, undefined);
  assert.deepEqual(saved.at(-1).pageCursors, { 20: "all-20" });

  // 老版固定候选列表沿用本地翻页，重新执行时不能携带它的游标或旧候选。
  await reopen({ ...history, featureSearch: { ...history.featureSearch, candidates: [hit] } });
  assert.equal(render().filter.disabled, true);
  const before = requests.length;
  render().click("上一页");
  await settle();
  assert.equal(requests.length, before);
  assert.deepEqual(saved.at(-1).pageCursors, {});
  render().click("上一步");
  const fresh = await search(view => view.click("运行检索"), ["route-F2"], "fresh-20");
  assert.equal(fresh.cursor, undefined);
  assert.equal(fresh.candidates, undefined);
  assert.equal(saved.at(-1).featureSearch.candidates, undefined);
});
