const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { workspaceDraftSchema } = require("../../src/modules/report/domain/workspace-draft.ts");

const features = ["锂电池", "温度采集", "热交换器"].map((text, i) => ({
  id: "F" + (i + 1), text, importance: "CORE", isInnovation: true, synonyms: [],
}));
const routes = features.map(({ id, text }, index) => ({
  id: "route-" + id, label: text, featureId: id, keywords: [text], ipcCodes: [ ["H01M"], ["G01K"], ["F28F"] ][index],
  purpose: "SEMANTIC", keywordMatch: "all", searchMode: ["keywords", "ipc", "keywords_ipc"][index],
}));
const retrievalPlan = { mode: "feature-semantic", preparationStage: "queries", features, routes };
const disclosure = { technicalSolution: "一种用于锂电池的温度采集设备，使用热交换器调节温度。" };
const patent = (i, ...retrievalRouteIds) => ({
  id: "D" + i, title: "散热专利第" + i + "件", docNumber: String(121456780 + i),
  kind: "A", applicant: "示例企业", abstract: "冷却结构", ipcCodes: [], retrievalRouteIds,
});

async function open(t, width, respond) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", reducedMotion: "reduce",
    viewport: { width, height: 840 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const data = req.headers()["content-type"]?.startsWith("multipart/") ? req.postData() : req.postData() ? req.postDataJSON() : null;
    const reply = json => route.fulfill({ json });
    if (path === "/api/report/ipc-meanings") return reply({ descriptions: {}, ancestors: {} });
    if (path === "/api/agent/conversations" || path === "/api/agent/disclosures") return reply({ items: [] });
    try { return reply(respond(path, data)); }
    catch (error) { errors.push(error.message); return route.fulfill({ status: 400, json: { error: error.message } }); }
  });
  const scope = page.getByRole("group", { name: "按检索来源筛选" });
  const method = scope.getByRole("combobox", { name: "检索方式", exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  return { page, errors, scope, method, button };
}

test("报告从所有候选筛选，跨来源选篇、翻页与重新打开后保留范围", async t => {
  let draft, revision = 0;
  const items = Array.from({ length: 12 }, (_, i) => patent(i, "route-F1:keyword"));
  items.push(patent(12, "route-F1:keyword", "route-F2:keyword"), patent(13, "route-F2:keyword"), patent(14, "route-F3:keyword"), patent(15, "route-F1:semantic"));
  const state = {
    disclosure, retrievalPlan, strategy: { topic: "电池", keywords: ["锂电池"], ipcCodes: [] },
    searchResult: { total: 42, items }, generatedFormula: '(("锂电池")) OR ((G01K)) OR (("热交换器") AND (F28F))',
  };
  const report = { id: "report", workflowRunId: "run", conversationId: "sources", currentStage: "document-selection",
    status: "awaiting_approval", state, pendingApproval: { kind: "document-selection", data: { items } } };
  const { page, errors, scope, method, button } = await open(t, 1180, (path, body) => {
    if (path === "/api/agent/reports/workspace") {
      draft = workspaceDraftSchema.parse(body.draft);
      return { revision: ++revision };
    }
    if (path === "/api/agent/reports" && !body) return { report, workspace: { draft, revision } };
    throw new Error("不应重新执行检索 " + path);
  });
  await page.goto("/report?conversationId=sources");
  await page.getByRole("tab", { name: "专利检索" }).click();
  await button("专利检索结果").click();
  const list = page.getByRole("region", { name: "候选专利" });
  const boxes = list.getByRole("checkbox");
  await boxes.first().check();
  await button("下一页").click();
  await method.selectOption("ipc");
  assert.equal(await boxes.count(), 2);
  assert.equal(await button("下一页").count(), 0);
  assert.match(await list.innerText(), /散热专利第12件[\s\S]*关键词检索[\s\S]*仅 IPC/);
  await boxes.last().check();
  await method.selectOption("semantic");
  assert.equal(await boxes.count(), 1);
  assert.match(await list.innerText(), /散热专利第15件/);
  await method.selectOption("");
  await scope.getByRole("combobox", { name: "技术特征", exact: true }).selectOption("F1");
  assert.equal(await scope.getByRole("combobox", { name: "检索式", exact: true }).locator("option").count(), 3);
  await scope.getByRole("combobox", { name: "检索式", exact: true }).selectOption("route-F1:keyword");
  await button("下一页").click();
  assert.equal(await boxes.count(), 3);
  await method.selectOption("ipc");
  await button("只看已选 (2)").click();
  assert.equal(await boxes.count(), 1);
  assert.ok(await boxes.first().isChecked());
  for (let i = 0; i < 50 && !draft?.search.onlySelected; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(errors, []);
  assert.deepEqual(draft.search.resultFilter, { method: "ipc" });
  await page.reload();
  assert.equal(await method.inputValue(), "ipc");
  assert.equal(await boxes.count(), 1);
  await button("清除来源筛选").click();
  assert.equal(await boxes.count(), 2);
  assert.ok(await boxes.first().isChecked() && await boxes.last().isChecked());
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test("独立检索式切换来源从第一页查询，翻页沿用所选范围，历史可恢复", async t => {
  const requests = [];
  const id = "saved";
  let history = {
    fileName: "技术方案", selectedTemplate: "keywords-only", keywords: ["锂电池"], ipcList: [], formula: '("锂电池")',
    results: [], total: 100, offset: 20, pageCursors: { 20: "before" }, confirmed: true,
    featureSearch: { disclosure, retrievalPlan, warnings: [] },
  };
  const { page, errors, scope, method, button } = await open(t, 375, (path, body) => {
    if (path === "/api/agent/conversations/saved") return { conversation: { id, type: "search_formula" }, searchResults: history };
    if (path === "/api/patent/search-formula-history") { history = body; return { id }; }
    if (path === "/api/agent/patent-search-strategy") {
      requests.push(body);
      return { items: [patent(body.cursor ? 22 : 1, ...(body.routeIds || ["route-F1", "route-F2"]))],
        total: 21, nextCursor: body.cursor ? undefined : "selected-20" };
    }
    throw new Error(path);
  });
  await page.goto("/patent-search-formula?conversationId=saved");
  await method.selectOption("ipc");
  await page.getByText("散热专利第1件", { exact: true }).waitFor();
  assert.deepEqual(requests[0].routeIds, ["route-F2"]);
  assert.equal(requests[0].cursor, undefined);
  await button("下一页").click();
  await page.getByText("散热专利第22件", { exact: true }).waitFor();
  assert.deepEqual(requests[1].routeIds, ["route-F2"]);
  assert.equal(requests[1].cursor, "selected-20");
  await button("上一页").waitFor();
  for (let i = 0; i < 30 && history.results[0]?.id !== "D22"; i++) await new Promise(resolve => setTimeout(resolve, 50));
  await page.reload();
  assert.equal(await method.inputValue(), "ipc");
  await page.getByText("散热专利第22件", { exact: true }).waitFor();
  await button("清除来源筛选").click();
  await page.getByText("散热专利第1件", { exact: true }).waitFor();
  assert.equal(requests[2].routeIds, undefined);
  assert.equal(requests[2].cursor, undefined);
  await scope.getByRole("combobox", { name: "技术特征与检索式" }).selectOption("route-F3");
  await scope.getByText('("热交换器") AND (F28F)', { exact: true }).waitFor();
  assert.deepEqual(requests[3].routeIds, ["route-F3"]);
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test("粘贴与上传同一短方案都可从提取特征走到检索结果，提交的检索条件一致", async t => {
  const submissions = [], transfers = [], saved = [];
  const targetStructure = {
    sourceIds: ["p1"], sourceBlocks: [{ id: "p1", text: disclosure.technicalSolution, locator: "技术方案" }],
    targets: [], relations: [], alternatives: [], schemeGroups: [], memberships: [],
    features: features.map(({ id, text }) => ({
      id, text, hierarchyLevel: "L1", type: "CORE", sourceIds: ["p1"], attributionStatus: "UNRESOLVED",
      citations: [{ sourceId: "p1", quote: text }], sourceStatus: "LOCATED", reviewStatus: "CONFIRMED",
    })),
  };
  const plan = { ...retrievalPlan, queryScope: "L1", targetStructure };
  const { page, button, errors } = await open(t, 1100, (path, body) => {
    if (path === "/api/patent/search-formula-history") { saved.push(body); return { id: "saved" }; }
    if (path === "/api/agent/conversations/saved")
      return { conversation: { id: "saved", type: "search_formula" }, searchResults: saved.at(-1) };
    if (path !== "/api/agent/patent-search-strategy") throw new Error(path);
    if (typeof body === "string") {
      transfers.push(body);
      return { disclosure, retrievalPlan: { ...plan, preparationStage: "features" },
        strategy: { keywords: [], ipcCodes: [], topic: "温控" } };
    }
    if (body.action === "generate-formula-feature-queries") return { retrievalPlan: plan };
    if (body.action === "search-formula-features") {
      submissions.push(body);
      return { total: 1, items: [patent(1, "route-F1", "route-F2")] };
    }
    throw new Error(body.action);
  });
  for (const mode of ["file", "text"]) {
    const ready = page.waitForResponse(response => response.url().includes("/api/agent/conversations"));
    await page.goto("/patent-search-formula");
    await ready;
    if (mode === "file") {
      const chooser = page.waitForEvent("filechooser");
      await button("选择交底书").click();
      await (await chooser).setFiles({
        name: "short.txt", mimeType: "text/plain", buffer: Buffer.from(disclosure.technicalSolution),
      });
    } else {
      await page.getByRole("radio", { name: "输入文本" }).check();
      await page.getByRole("textbox", { name: /技术方案文本/ }).fill(disclosure.technicalSolution);
    }
    await button("开始提取技术特征").click();
    await button("下一步：生成检索条件").click();
    await button("运行检索").click();
    await page.getByText("散热专利第1件", { exact: true }).waitFor();
    const sources = await page.locator('[aria-label="命中来源"]').innerText();
    assert.match(sources, /L1-01.*锂电池.*关键词检索/s);
    assert.match(sources, /L1-02.*温度采集.*仅 IPC/s);
  }
  assert.match(transfers[0], /name="file"; filename="short.txt"/);
  assert.match(transfers[1], /name="text"/);
  assert.ok(transfers.every(body => body.includes(disclosure.technicalSolution) && body.includes("feature-semantic")));
  assert.equal(submissions.length, 2);
  assert.deepEqual(submissions[0], submissions[1]);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].formula, saved[1].formula);
  assert.deepEqual(errors, []);
});
