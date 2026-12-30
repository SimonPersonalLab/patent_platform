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

const method = page => page.getByRole("combobox", { name: "检索方式", exact: true });
const feature = page => page.getByRole("combobox", { name: "技术特征", exact: true });
const mainCount = (page, count) => page.getByRole("heading", { name: "专利检索结果 " + count + " 篇" }).waitFor();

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
  const button = name => page.getByRole("button", { name, exact: true });
  return { page, errors, scope, button };
}

test("主结果和扩展线索可切换，证据可展开，来源筛选跨范围并重置游标", async t => {
  const pages = [];
  const passage = { section: "claim", location: "权利要求 1", terms: ["电池", "温度"], excerpt: "壳体中设有电池和温度传感器。" };
  const { page, errors, button } = await open(t, 390, (path, body) => {
    if (path.endsWith("/workspace")) {
      workspaceDraftSchema.parse(body.draft);
      return { revision: body.revision + 1 };
    }
    if (path === "/api/agent/reports" && body) {
      const items = [{ ...patent(1, "manual:keyword"), passage }];
      const exploration = { status: "ready", ranking: 2, keyword: 1, semantic: 12, both: 1, vectors: [],
        layers: { main: 1, expanded: 11 }, review: { checked: 12, passages: [{ id: "D1", version: "v", ...passage }] } };
      const report = { id: "run", workflowRunId: "run", conversationId: "new", currentStage: "document-selection",
        status: "awaiting_approval", state: { manualSearch: body.manualSearch, disclosure, searchResult: { total: 1, items, exploration } },
        pendingApproval: { kind: "document-selection", data: { items } } };
      return { conversation: { id: "new" }, report };
    }
    if (path.endsWith("/results")) {
      pages.push(body);
      const number = body.routes ? 5 : body.layer === "all" ? 4 : body.cursor ? 3 : 2;
      return { items: [patent(number, "manual:semantic")], total: body.layer === "expanded" ? 11 : 12,
        next: body.cursor ? undefined : [0.5, "D2"] };
    }
    throw new Error(path);
  });
  await page.goto("/report?tool=search");
  await page.locator("#manual-query").fill("电池 AND 温度");
  await button("检索专利").click();
  await page.locator("details summary").filter({ hasText: "权利要求 1" }).click();
  await page.getByText(passage.excerpt, { exact: true }).waitFor();
  if (process.env.RECALL_SCREENSHOT) {
    await page.getByRole("group", { name: "结果范围" }).evaluate(node => node.scrollIntoView({ block: "center" }));
    await page.screenshot({path:process.env.RECALL_SCREENSHOT});
  }
  const waitForRow = n => page.getByText("散热专利第" + n + "件", { exact: true }).first().waitFor();
  await button("扩展线索 11").click();
  await waitForRow(2);
  await button("下一页").click();
  await waitForRow(3);
  await button("全部 12").click();
  await waitForRow(4);
  await method(page).selectOption("semantic");
  await waitForRow(5);
  await button("主结果 1").click();
  await waitForRow(1);
  assert.deepEqual(pages, [
    { filter: "", layer: "expanded" }, { filter: "", layer: "expanded", cursor: [0.5, "D2"] },
    { filter: "", layer: "all" }, { filter: "", routes: ["manual:semantic"] },
  ]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
});

test("统一检索严格限定 IPC、服务端翻页、跨轮收藏和已选文献核验", async t => {
  const queries = [], pages = [];
  let submitted;
  const { page, errors, button } = await open(t, 390, (path, body) => {
    if (path === "/api/agent/reports/workspace") {
      workspaceDraftSchema.parse(body.draft);
      return { revision: body.revision + 1 };
    }
    if (path === "/api/agent/reports" && body) {
      const manualSearch = body.manualSearch;
      queries.push(manualSearch);
      const id = "run" + queries.length;
      const items = [patent(queries.length, ...(queries.length === 1 ? ["manual:keyword", "manual:semantic"] : ["manual:semantic"]))];
      const exploration = { status: "ready", keyword: 10, semantic: 14, both: 3, vectors: [], next: [0.8, "D10"] };
      const report = { id, workflowRunId: id, conversationId: "new", currentStage: "document-selection", status: "awaiting_approval",
        state: { manualSearch, disclosure, searchResult: { total: 21, items, exploration } },
        pendingApproval: { kind: "document-selection", data: { items } } };
      return { conversation: { id: "new" }, report };
    }
    if (path.endsWith("/results")) {
      pages.push(body);
      return { items: [patent(20, "manual:semantic")], total: 11, next: body.cursor ? undefined : [0.4, "D10"] };
    }
    if (path.endsWith("/resume")) {
      submitted = body.data;
      return { report: { id: "stop", status: "failed" } };
    }
    throw new Error(path);
  });
  await page.goto("/report?tool=search");
  const input = page.locator("#manual-query");
  await input.fill("散热");
  await page.locator("#common-ipc").fill("G01K");
  assert.equal(await page.getByLabel("语义候选上限").count(), 0);
  await button("检索专利").click();
  await method(page).selectOption("semantic");
  await page.getByText("散热专利第20件", { exact: true }).first().waitFor();
  assert.equal(await method(page).inputValue(), "semantic");
  await button("下一页").click();
  await page.getByText("2 / 2", { exact: true }).waitFor();
  assert.deepEqual(pages.splice(0), [
    { filter: "", routes: ["manual:semantic"] }, { filter: "", routes: ["manual:semantic"], cursor: [0.4, "D10"] },
  ]);
  await method(page).selectOption("");
  await page.getByText("散热专利第1件", { exact: true }).first().waitFor();
  assert.equal(await button("清除来源筛选").count(), 0);
  assert.equal(await page.getByText(/仅语义补充|按相关性筛选|含整体方案语义/).count(), 0);
  await page.getByRole("combobox", { name: "检索方式" }).selectOption("semantic");
  await page.getByText("散热专利第20件", { exact: true }).first().waitFor();
  await button("下一页").click();
  await page.getByText("2 / 2", { exact: true }).waitFor();
  assert.equal(queries[0].exploration.mode, "hybrid");
  assert.equal(queries[0].exploration.topK, undefined);
  assert.equal(queries[0].exploration.ipcPolicy, "strict");
  assert.deepEqual(pages, [{ filter: "", routes: ["manual:semantic"] }, { filter: "", routes: ["manual:semantic"], cursor: [0.4, "D10"] }]);
  await button("收藏 CN121456800A").click();
  await button("专利检索").click();
  await input.fill("");
  assert.equal(await button("仅输入技术方案").count(), 0);
  assert.equal(await page.locator("#common-ipc").inputValue(), "G01K");
  await page.locator("#semantic-query").fill(disclosure.technicalSolution);
  await button("检索专利").click();
  await button("收藏夹 (1)").click();
  assert.equal(queries[1].formula, undefined);
  assert.equal(queries[1].exploration.mode, "semantic");
  await page.getByRole("dialog").getByRole("checkbox").check();
  await page.keyboard.press("Escape");
  await button("带入报告").click();
  await page.getByText("散热专利第20件", { exact: true }).first().waitFor();
  await Promise.all([page.waitForResponse("**/api/agent/reports/*/resume"), button("生成检索报告").click()]);
  assert.deepEqual(submitted.publicationNumbers, ["CN121456800A"]);
  assert.deepEqual(submitted.selectedPatentIds, []);
  assert.equal(queries.length, 2);
  assert.deepEqual(errors, []);
});

test("同为 IPC 的两条检索式可直接切换，服务端使用准确分组并保留文字筛选和勾选", async t => {
  const pages = [];
  const items = [patent(1, "formula-group:0", "formula-group:1")];
  const { page, button, scope, errors } = await open(t, 1180, (path, body) => {
    if (path === "/api/agent/reports/workspace") return { revision: body.revision + 1 };
    if (path === "/api/agent/reports" && body) {
      const exploration = { status: "skipped", keyword: 22, semantic: 0, both: 0, vectors: [] };
      const report = { id: "groups", workflowRunId: "run", conversationId: "groups",
        currentStage: "document-selection", status: "awaiting_approval",
        state: { manualSearch: body.manualSearch, disclosure, searchResult: { total: 22, items, exploration } },
        pendingApproval: { kind: "document-selection", data: { items } } };
      return { conversation: { id: "groups" }, report };
    }
    if (path.endsWith("/results")) {
      pages.push(body);
      return { items, total: body.routes?.[0] === "formula-group:1" ? 4 : body.routes ? 2 : 6 };
    }
    throw new Error(path);
  });
  await page.goto("/report?tool=search");
  await page.locator("#manual-query").fill("(IPC=G01K) OR (IPC=F28F)");
  await button("检索专利").click();
  const box = page.getByRole("checkbox", { name: /选择专利/ });
  await box.check();
  assert.equal(await page.getByRole("combobox", { name: /^技术特征$|^检索方式$/ }).count(), 2);
  await feature(page).selectOption("formula-group:0");
  await mainCount(page, 2);
  const input = page.getByRole("searchbox", { name: "筛选本次结果" });
  await Promise.all([page.waitForResponse("**/api/agent/reports/*/results"), input.fill("散热")]);
  await feature(page).selectOption("formula-group:1");
  await mainCount(page, 4);
  assert.match(await feature(page).locator("option:checked").innerText(), /IPC=F28F/);
  assert.equal(await feature(page).inputValue(), "formula-group:1");
  await button("清除来源筛选").click();
  await mainCount(page, 6);
  assert.deepEqual(pages, [
    { filter: "", routes: ["formula-group:0"] }, { filter: "散热", routes: ["formula-group:0"] },
    { filter: "散热", routes: ["formula-group:1"] }, { filter: "散热" },
  ]);
  assert.equal(await input.inputValue(), "散热");
  assert.ok(await box.isChecked());
  assert.deepEqual(errors, []);
});

test("结果顶部的检索记录、收藏夹和筛选控件在滚动时固定，窄屏无横向溢出", async t => {
  const items = Array.from({ length: 10 }, (_, n) => patent(n, "manual:keyword", "manual:semantic"));
  const { page, errors, button } = await open(t, 1366, (path, body) => {
    if (path.endsWith("/workspace")) return { revision: body.revision + 1 };
    if (path === "/api/agent/reports" && body) {
      const exploration = { status: "ready", ranking: 2, keyword: 10, semantic: 10, both: 10, vectors: [] };
      const report = { id: "run", workflowRunId: "run", conversationId: "new", currentStage: "document-selection",
        status: "awaiting_approval", state: { manualSearch: body.manualSearch, disclosure, searchResult: { total: 10, items, exploration } },
        pendingApproval: { kind: "document-selection", data: { items } } };
      return { conversation: { id: "new" }, report };
    }
    throw new Error(path);
  });
  await page.goto("/report?tool=search");
  await page.locator("#manual-query").fill("散热");
  await button("检索专利").click();
  await button("检索记录").waitFor();
  const header = page.getByRole("region", { name: "候选专利" }).locator("header");
  const scrolling = page.locator("[data-report-scroll]");
  const search = page.getByRole("searchbox", { name: "筛选本次结果" });
  const controls = [method(page), feature(page), search, button("检索记录"), button("收藏夹 (0)")];
  const positions = () => Promise.all(controls.map(async field => (await field.boundingBox()).y));
  const before = await positions();
  assert.equal(before[0], before[1]);
  assert.ok(Math.abs(before[1] - before[2]) <= 2 && before[3] === before[4] && before[3] < before[0]);
  await scrolling.evaluate(el => el.scrollTop = 560);
  await page.waitForFunction(() => document.querySelector("[data-report-scroll]").scrollTop >= 500);
  assert.deepEqual(await positions(), before);
  assert.equal(await page.getByRole("group", { name: "命中来源" }).count(), 0);
  await button("收藏夹 (0)").click();
  await page.getByRole("dialog").getByText("本项目收藏夹").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: /选择专利/ }).nth(5).check();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 812 });
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await scrolling.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const footer = page.getByRole("complementary", { name: "已选专利" });
    assert.ok((await footer.boundingBox()).height < 80);
  }
  assert.deepEqual(errors, []);
});

test("跨三页勾选 21 篇专利，保存草稿并全部带入报告", async t => {
  const all = Array.from({ length: 21 }, (_, i) => ({ ...patent(i, "manual:keyword"), pubDate: "2024-02-01" }));
  const items = all.slice(0, 10);
  const exploration = { status: "skipped", keyword: 21, semantic: 0, both: 0, vectors: [], next: [10, "D9"] };
  let draft, submitted, report, revision = 0;
  const { page, button, errors } = await open(t, 1180, (path, body) => {
    if (path === "/api/agent/reports/workspace") {
      draft = workspaceDraftSchema.parse(body.draft);
      return { revision: ++revision };
    }
    if (path === "/api/agent/reports" && !body) return { report, workspace: { draft, revision } };
    if (path === "/api/agent/reports" && body) {
      report = { id: "search", workflowRunId: "run", conversationId: "bulk",
        currentStage: "document-selection", status: "awaiting_approval",
        state: { manualSearch: body.manualSearch, disclosure, searchResult: { total: all.length, items, exploration } },
        pendingApproval: { kind: "document-selection", data: { items } } };
      return { conversation: { id: "bulk" }, report };
    }
    if (path.endsWith("/results")) {
      const [start] = body.cursor;
      return { items: all.slice(start, start + 10), total: all.length, next: start === 10 ? [20, "D19"] : undefined };
    }
    if (path.endsWith("/resume")) {
      submitted = body.data;
      return { report: { id: "stop", status: "failed" } };
    }
    throw new Error(path);
  });
  await page.goto("/report?tool=search");
  await page.locator("#manual-query").fill("散热");
  await button("检索专利").click();
  for (const [i, item] of all.entries()) {
    if (i && i % 10 === 0) await button("下一页").click();
    await page.getByRole("checkbox", { name: "选择专利 CN" + item.docNumber + "A " + item.title, exact: true }).check();
  }
  await button("已选 21 篇").waitFor();
  await button("带入报告").click();
  const list = page.getByRole("list", { name: "已添加的对比文献" });
  await list.waitFor();
  assert.equal(await list.getByRole("listitem").count(), all.length);
  for (let i = 0; i < 60 && draft?.report.publications?.length !== 11; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(errors, []);
  assert.deepEqual(draft.search.selection, all.map(item => item.id));
  assert.equal(draft.report.publications.length, 11);
  await page.goto("/report?conversationId=bulk");
  await list.waitFor();
  assert.equal(await list.getByRole("listitem").count(), all.length);
  await Promise.all([page.waitForResponse("**/api/agent/reports/*/resume"), button("生成检索报告").click()]);
  assert.deepEqual(submitted.selectedPatentIds, items.map(item => item.id));
  assert.deepEqual(submitted.publicationNumbers, all.slice(10).map(item => "CN" + item.docNumber + "A"));
  assert.deepEqual(errors, []);
});

test("按技术特征和检索方式联动筛选，切换全部方式保留当前特征", async t => {
  const { featureStrategy } = require("../../src/modules/report/domain/result-sources.ts");
  const items = [patent(1, "unit:0:keyword", "unit:1:semantic", "solution:semantic")];
  const exploration = { status: "ready", keyword: 4, semantic: 3, both: 2, vectors: [],
    counts: { "unit:0": { keyword: 3, semantic: 2, both: 1 }, "unit:1": { keyword: 2, semantic: 1, both: 0 },
      solution: { keyword: 0, semantic: 1, both: 0 } } };
  const state = { disclosure, manualSearch: featureStrategy(retrievalPlan, "OR", disclosure.technicalSolution), searchResult: { total: 5, items, exploration } };
  const report = { id: "report", workflowRunId: "run", conversationId: "fresh", currentStage: "document-selection",
    status: "awaiting_approval", state, pendingApproval: { kind: "document-selection", data: { items } } };
  const requests = [];
  const { page, errors, scope, button } = await open(t, 390, (path, body) => {
    if (path === "/api/agent/reports/workspace") {
      workspaceDraftSchema.parse(body.draft);
      return { revision: body.revision + 1 };
    }
    if (path === "/api/agent/reports" && !body) return { report, workspace: { revision: 0 } };
    if (path.endsWith("/results")) {
      requests.push(body.routes);
      return { items, total: 1 };
    }
    throw new Error(path);
  });
  await page.goto("/report?conversationId=fresh");
  await page.getByRole("tab", { name: "专利检索" }).click();
  await button("专利检索结果").click();
  const change = (name, value) => Promise.all([page.waitForResponse("**/api/agent/reports/*/results"),
    scope.getByRole("combobox", { name }).selectOption(value)]);
  await change("检索方式", "semantic");
  await change("技术特征", "unit:1");
  assert.deepEqual(requests.at(-1), ["unit:1:semantic"]);
  assert.match(await feature(page).locator("option:checked").innerText(), /F2.*温度采集/);
  await change("检索方式", "");
  assert.deepEqual(requests.at(-1), ["unit:1:keyword", "unit:1:semantic"]);
  assert.equal(await scope.getByRole("combobox", { name: "技术特征" }).inputValue(), "unit:1");
  await change("检索方式", "formula");
  assert.deepEqual(requests.at(-1), ["unit:1:keyword"]);
  await change("检索方式", "semantic");
  await change("技术特征", "solution");
  assert.deepEqual(requests.at(-1), ["solution:semantic"]);
  assert.equal(await scope.getByRole("combobox", { name: "技术特征" }).inputValue(), "solution");
  assert.equal(await scope.getByRole("combobox", { name: "检索方式" }).inputValue(), "semantic");
  assert.ok(!((await scope.innerText()).includes(disclosure.technicalSolution)));
  await button("专利检索").click();
  assert.equal(await page.getByRole("checkbox", { name: "整体技术方案语义检索" }).count(), 0);
  assert.deepEqual(await page.getByRole("group", { name: "语义检索输入" }).getByRole("textbox").evaluateAll(els => els.map(el => el.value)), features.map(f => f.text));
  assert.deepEqual(errors, []);
});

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
  const { page, errors, scope, button } = await open(t, 1180, (path, body) => {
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
  assert.equal(await list.getByRole("combobox").count(), 3);
  await method(page).selectOption("formula");
  await feature(page).selectOption("route-F2");
  assert.equal(await boxes.count(), 2);
  assert.equal(await button("下一页").count(), 0);
  assert.match(await list.innerText(), /散热专利第12件/);
  assert.equal(await list.locator('[aria-label="命中来源"]').count(), 0);
  assert.equal(await feature(page).inputValue(), "route-F2");
  await boxes.last().check();
  await feature(page).selectOption("route-F1");
  assert.equal(await boxes.count(), 10);
  await button("下一页").click();
  assert.equal(await boxes.count(), 3);
  await button("清除来源筛选").click();
  assert.equal(await scope.getByRole("combobox").count(), 3);
  await button("下一页").click();
  assert.equal(await boxes.count(), 6);
  await method(page).selectOption("semantic");
  await feature(page).selectOption("route-F1");
  assert.equal(await boxes.count(), 1);
  assert.match(await list.innerText(), /散热专利第15件/);
  await button("清除来源筛选").click();
  await button("下一页").click();
  await feature(page).selectOption("route-F2");
  await button("只看已选 (2)").click();
  assert.equal(await boxes.count(), 1);
  assert.ok(await boxes.first().isChecked());
  for (let i = 0; i < 50 && !draft?.search.onlySelected; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(errors, []);
  assert.deepEqual(draft.search.resultFilter, { routeId: "route-F2" });
  await page.reload();
  assert.equal(await feature(page).inputValue(), "route-F2");
  assert.match(await feature(page).locator("option:checked").innerText(), /F2.*温度采集/);
  assert.equal(await boxes.count(), 1);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button("清除来源筛选").click();
  assert.equal(await boxes.count(), 2);
  assert.ok(await boxes.first().isChecked() && await boxes.last().isChecked());
  assert.deepEqual(errors, []);
});

test("独立检索式切换来源从第一页查询，翻页沿用所选范围，历史可恢复", async t => {
  const requests = [];
  const id = "saved";
  let history = {
    fileName: "技术方案", selectedTemplate: "keywords-only", keywords: ["锂电池"], ipcList: [], formula: '("锂电池")',
    results: [patent(19, "route-F1", "route-F2", "route-F3")], total: 100, offset: 20, pageCursors: { 20: "before" }, confirmed: true,
    featureSearch: { disclosure, retrievalPlan, warnings: [] },
  };
  const { page, errors, scope, button } = await open(t, 375, (path, body) => {
    if (path === "/api/agent/conversations/saved") return { conversation: { id, type: "search_formula" }, searchResults: history };
    if (path === "/api/patent/search-formula-history") { history = body; return { id }; }
    if (path === "/api/agent/patent-search-strategy") {
      requests.push(body);
      return { items: [patent(body.cursor ? 22 : 1, ...(body.routeIds || ["route-F1", "route-F2", "route-F3"]))],
        total: 21, nextCursor: body.cursor ? undefined : "selected-20" };
    }
    throw new Error(path);
  });
  await page.goto("/patent-search-formula?conversationId=saved");
  await feature(page).selectOption("route-F2");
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
  assert.equal(await feature(page).inputValue(), "route-F2");
  await page.getByText("散热专利第22件", { exact: true }).waitFor();
  await button("清除来源筛选").click();
  await page.getByText("散热专利第1件", { exact: true }).waitFor();
  assert.equal(requests[2].routeIds, undefined);
  assert.equal(requests[2].cursor, undefined);
  assert.equal(await scope.getByRole("combobox").count(), 2);
  await Promise.all([page.waitForResponse("**/api/agent/patent-search-strategy"), feature(page).selectOption("route-F3")]);
  await feature(page).locator('option[value="route-F3"]:checked').waitFor({ state: "attached" });
  assert.match(await feature(page).locator("option:checked").innerText(), /F3.*热交换器/);
  assert.deepEqual(requests[3].routeIds, ["route-F3"]);
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test("仅含检索式的旧记录带入独立检索，下拉筛选保留特征编号、名称和跨页范围", async t => {
  const plan = { ...retrievalPlan, targetStructure: {
    features: features.map(feature => ({ ...feature, hierarchyLevel: "L1" })),
  } };
  const history = {
    fileName: "电池", selectedTemplate: "keywords-only", keywords: ["锂电池"], ipcList: [], formula: '("锂电池")',
    results: [], total: 0, confirmed: true, featureSearch: { disclosure: { ...disclosure, technicalSolution: "" }, retrievalPlan: plan, warnings: [] },
  };
  const { page, button, errors } = await open(t, 1180, path => {
    if (path === "/api/agent/conversations/source") return { conversation: { id: "source", type: "search_formula" }, searchResults: history };
    throw new Error(path);
  });
  const pages = [];
  await page.context().route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = json => route.fulfill({ json });
    if (path.endsWith("/patent-search/run")) {
      const { strategy } = req.postDataJSON();
      return reply({ conversationId: "search", searchResults: { strategy, paginatedAll: true,
        items: [patent(1, "formula-group:0", "formula-group:1")], total: 22, limit: 10, offset: 0, nextCursor: "all-next" } });
    }
    if (path.endsWith("/patent-search/page")) {
      const body = req.postDataJSON();
      pages.push(body);
      return reply({ items: [patent(body.cursor ? 3 : 2)], total: 11, limit: 10, offset: 0,
        nextCursor: body.cursor ? undefined : "filtered-next" });
    }
    return reply({ items: [] });
  });
  await page.goto("/patent-search-formula?conversationId=source");
  const popup = page.waitForEvent("popup");
  await button("合并全部检索式（OR）并应用").click();
  const search = await popup;
  search.setDefaultTimeout(10000);
  await search.setViewportSize({ width: 375, height: 800 });
  await search.getByRole("button", { name: "应用检索式并检索" }).click();
  const scope = search.getByRole("group", { name: "按检索来源筛选" });
  const ipc = feature(search);
  await ipc.waitFor();
  assert.equal(await search.getByRole("combobox", { name: /^技术特征$|^检索方式$/ }).count(), 2);
  await ipc.selectOption("formula-group:1");
  await search.getByText("散热专利第2件", { exact: true }).first().waitFor();
  assert.match(await ipc.locator("option:checked").innerText(), /L1-02.*温度采集/);
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(pages[0].strategy.formula, "((G01K))");
  await search.getByRole("button", { name: "下一页" }).click();
  await search.getByText("散热专利第3件", { exact: true }).first().waitFor();
  assert.equal(pages[1].cursor, "filtered-next");
  assert.equal(pages[1].strategy.formula, pages[0].strategy.formula);
  await scope.getByRole("button", { name: "清除来源筛选" }).click();
  await search.getByText("散热专利第1件", { exact: true }).first().waitFor();
  await feature(search).selectOption("formula-group:0");
  await search.getByText("散热专利第2件", { exact: true }).first().waitFor();
  assert.equal(pages[2].cursor, undefined);
  assert.equal(pages[2].strategy.formula, '(("锂电池"))');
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
    const sources = await feature(page).locator("option").allTextContents();
    assert.ok(sources.some(text => /L1-01.*锂电池/.test(text)));
    assert.ok(sources.some(text => /L1-02.*温度采集/.test(text)));
    assert.equal(await page.locator('[aria-label="命中来源"]').count(), 0);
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

test("纯语义命中时保留整轮统计，三种检索式均显示零篇", async t => {
  const formula = '"化学电池" OR H01M14/00';
  const formulaSet = { modes: ["keywords", "keywords_ipc", "ipc"], keyword: '("化学电池")', ipcCodes: ["H01M14/00"] };
  const manualSearch = {
    formula, keywords: [], ipcCodes: [], topic: "化学电池",
    formulaLabels: { formula, connector: "OR", features: [{ label: "检索式 1", title: "化学电池", formula, formulaSet }] },
    exploration: { mode: "hybrid", semanticText: "化学电池", ipc: "", ipcPolicy: "strict" },
  };
  const items = Array.from({ length: 5 }, (_, i) => patent(i, "unit:0:semantic"));
  const exploration = { status: "ready", keyword: 0, semantic: 5, both: 0, vectors: [] };
  const report = { id: "report", workflowRunId: "run", conversationId: "counts", currentStage: "document-selection",
    status: "awaiting_approval", state: { manualSearch, searchResult: { total: 5, items, exploration } },
    pendingApproval: { kind: "document-selection", data: { items } } };
  const { page, errors, scope, button } = await open(t, 1366, (path, body) => {
    if (path.endsWith("/workspace")) return { revision: body.revision + 1 };
    if (path === "/api/agent/reports" && !body) return { report, workspace: { revision: 0 } };
    if (path.endsWith("/results")) return body.routes.includes("unit:0:semantic") ? { items, total: 5 } : { items: [], total: 0 };
    throw new Error(path);
  });
  await page.goto("/report?conversationId=counts");
  await page.getByRole("tab", { name: "专利检索" }).click();
  await button("专利检索结果").click();
  await mainCount(page, 5);
  const header = page.getByRole("region", { name: "候选专利" }).locator("header");
  const type = scope.getByRole("combobox", { name: "检索式类型" });
  const summary = "本次共检索到 5 篇专利，其中检索式命中 0 篇，语义检索命中 5 篇，双路命中 0 篇。";
  assert.ok((await header.textContent()).includes(summary));
  assert.deepEqual(await method(page).locator("option").allTextContents(), ["全部方式（5）", "混合检索（0）", "检索式检索（0）", "语义检索（5）"]);
  assert.deepEqual(await type.locator("option").allTextContents(), ["全部类型（5）", "仅关键词（0）", "关键词 + IPC（0）", "仅 IPC（0）"]);
  for (const width of [1366, 768, 390]) {
    await page.setViewportSize({ width, height: 840 });
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await header.evaluate(node => node.scrollWidth <= node.clientWidth));
    if (process.env.RESULT_COUNT_PREVIEW) await header.screenshot({ path: process.env.RESULT_COUNT_PREVIEW + "/" + width + ".png" });
  }
  await type.selectOption("keywords");
  await mainCount(page, 0);
  assert.ok((await header.textContent()).includes(summary));
  await method(page).selectOption("semantic");
  await mainCount(page, 5);
  assert.ok(await type.isDisabled());
  assert.deepEqual(errors, []);
});

test("三项来源筛选联动，混合检索按所选特征内的检索式配对，翻页、切换语义及标签跳转", async t => {
  const { featureStrategy } = require("../../src/modules/report/domain/result-sources.ts");
  const { withFormulaDefaults } = require("../../src/modules/report/domain/report-keyword-formula.ts");
  const manualSearch = featureStrategy(withFormulaDefaults({ ...retrievalPlan, routes: [routes[0], { ...routes[1], ipcCodes: [] }] }));
  const items = [patent(1, "unit:0:keywords", "unit:0:keywords_ipc", "unit:0:ipc", "unit:0:semantic"),
    patent(2, "unit:1:keywords", "unit:0:semantic")];
  const exploration = { status: "ready", ranking: 2, keyword: 12, semantic: 12, both: 11, vectors: [] };
  const state = { manualSearch, disclosure, searchResult: { total: 12, items, exploration } };
  const report = { id: "report", workflowRunId: "run", conversationId: "types", currentStage: "document-selection",
    status: "awaiting_approval", state, pendingApproval: { kind: "document-selection", data: { items } } };
  const requests = [];
  const { page, errors, scope, button } = await open(t, 1280, (path, body) => {
    if (path.endsWith("/workspace")) {
      workspaceDraftSchema.parse(body.draft);
      return { revision: body.revision + 1 };
    }
    if (path === "/api/agent/reports" && !body) return { report, workspace: { revision: 0 } };
    if (path.endsWith("/results")) {
      requests.push(body);
      return { items: body.channel === "both" ? [items[0]] : items, total: 11, next: body.cursor ? undefined : [1, "D1"] };
    }
    throw new Error(path);
  });
  await page.goto("/report?conversationId=types");
  await page.getByRole("tab", { name: "专利检索" }).click();
  await button("专利检索结果").click();
  const type = scope.getByRole("combobox", { name: "检索式类型" });
  const send = async action => {
    await Promise.all([page.waitForResponse("**/api/agent/reports/*/results"), action()]);
    await page.getByText("散热专利第1件", { exact: true }).first().waitFor();
    return requests.at(-1);
  };
  const change = (select, value) => send(() => select.selectOption(value));
  assert.equal(await method(page).inputValue(), "");
  assert.equal(await type.locator("option").count(), 4);
  if (process.env.CONDITION_SCREENSHOTS) await page.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/results.png" });
  await change(method(page), "both");
  await change(feature(page), "unit:0");
  const mixed = await change(type, "keywords_ipc");
  assert.equal(mixed.channel, "both");
  assert.deepEqual(mixed.routes, ["unit:0:keywords_ipc"]);
  const next = await send(() => button("下一页").click());
  assert.deepEqual(next, { ...mixed, cursor: [1, "D1"] });
  const other = await change(feature(page), "unit:1");
  assert.deepEqual(other.routes, ["unit:1:keywords"]);
  assert.equal(other.cursor, undefined);
  assert.equal(await type.inputValue(), "");
  assert.equal(await type.locator("option").count(), 2);
  const sem = await change(method(page), "semantic");
  assert.deepEqual(sem.routes, ["unit:1:semantic"]);
  assert.equal(sem.channel, undefined);
  assert.ok(await type.isDisabled());
  const tagged = await send(() => button("F1 · 仅 IPC").click());
  assert.deepEqual(tagged.routes, ["unit:0:ipc"]);
  assert.equal(await method(page).inputValue(), "formula");
  assert.equal(await type.inputValue(), "ipc");
  await button("清除来源筛选").click();
  assert.equal(await method(page).inputValue(), "");
  assert.equal(await feature(page).inputValue(), "");
  assert.equal(await type.inputValue(), "");
  assert.deepEqual(errors, []);
});
