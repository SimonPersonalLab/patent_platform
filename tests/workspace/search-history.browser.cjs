const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { legacyReportTask } = require("../../src/modules/report/server/legacy-workspace.ts");

test("专利检索可在待确认记录和已完成记录之间连续切换，检索只提交当前会话", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const items = [
    { id: "battery", title: "电池散热", type: "search", status: "awaiting_approval" },
    { id: "motor", title: "电机控制", type: "search", status: "awaiting_approval" },
    { id: "cooling", title: "液冷系统", type: "search", status: "completed", hasSearchSnapshot: true },
  ];
  const report = legacyReportTask({
    ...items[2], resourceId: "owner",
    searchResults: { strategy: { topic: "液冷系统", formula: "液冷系统", keywords: [] }, items: [] },
  });
  const errors = [];
  const approvals = [];
  const grouping = Promise.withResolvers();
  const searching = Promise.withResolvers();
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/conversations")) return route.fulfill({ json: { items } });
    const item = items.find(entry => path.endsWith("/conversations/" + entry.id));
    if (item) {
      const pendingApproval = {
        runId: "run-" + item.id, toolCallId: "tool-" + item.id,
        strategy: { topic: item.title, keywords: [item.title], ipcCodes: [] },
      };
      return route.fulfill({ json: { conversation: { ...item, pendingApproval }, messages: [] } });
    }
    if (path.endsWith("/reports")) return route.fulfill({ json: { report, workspace: { revision: 0 } } });
    if (path.endsWith("/reports/workspace")) return route.fulfill({ json: { revision: request.postDataJSON().revision + 1 } });
    if (path.endsWith("/patent-search/keywords")) {
      await grouping.promise;
      return route.fulfill({ json: { keywordGroups: [{ keywords: ["电机控制"], operator: "AND" }] } });
    }
    if (path.endsWith("/approvals")) {
      approvals.push(request.postDataJSON());
      await searching.promise;
      return route.fulfill({ status: 503, json: { error: "模拟检索失败" } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  const history = item => page.getByRole("button").filter({ has: page.getByTitle(item.title, { exact: true }) });
  const openPending = async item => {
    await history(item).click();
    await page.getByText("待确认", { exact: true }).waitFor();
    await page.waitForFunction(title => document.querySelector('[aria-label="检索关键词"]')?.value === title, item.title);
    assert.equal(await history(item).getAttribute("aria-current"), "true");
  };
  for (const entry of ["/patent-search", "/report?tool=search", "/?reportId=cooling"]) {
    await page.goto(entry);
    await openPending(items[0]);
    assert.ok(await history(items[1]).isEnabled());
    await openPending(items[1]);
    await history(items[2]).click();
    await page.getByRole("button", { name: "专利检索", exact: true }).click();
    assert.equal(await page.locator("#manual-query").inputValue(), "液冷系统");
    await openPending(items[0]);
    await openPending(items[1]);
  }
  assert.equal(approvals.length, 0);

  const groupRequest = page.waitForRequest("**/patent-search/keywords");
  await page.getByRole("button", { name: "应用筛选条件并检索" }).click();
  await groupRequest;
  assert.ok(await history(items[0]).isDisabled());
  const approvalRequest = page.waitForRequest("**/approvals");
  grouping.resolve();
  await approvalRequest;
  assert.ok(await history(items[2]).isDisabled());
  searching.resolve();
  await openPending(items[0]);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].conversationId, "motor");
  assert.equal(approvals[0].runId, "run-motor");
  assert.equal(approvals[0].toolCallId, "tool-motor");
  assert.deepEqual(approvals[0].strategy.keywords, ["电机控制"]);
  assert.deepEqual(errors, []);
});

test("独立工作台按输入执行检索，附加 IPC 优先匹配时保留跨分类命中", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const queries = [];
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/patent-search/run")) {
      queries.push(route.request().postDataJSON().strategy);
      return route.fulfill({ status: 422, json: { error: "已记录本次请求" } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/patent-search");
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const submit = name => Promise.all([page.waitForResponse("**/patent-search/run"), click(name)]);
  await page.getByLabel("检索关键词", { exact: true }).fill("液冷 AND 电池");
  await page.getByLabel("IPC 分类号", { exact: true }).fill("H01M");
  await page.getByLabel("IPC 匹配方式", { exact: true }).selectOption("prefer");
  await submit("应用筛选条件并检索");
  assert.equal(queries[0].exploration.mode, "hybrid");
  assert.equal(queries[0].exploration.ipcPolicy, "prefer");
  assert.equal(queries[0].exploration.ipc, "H01M");
  assert.doesNotMatch(queries[0].formula, /H01M/);
  assert.equal(await page.getByRole("group", { name: "检索执行方式" }).count(), 0);
  await click("检索式");
  await page.getByLabel("完整检索式", { exact: true }).fill("液冷 AND H01M");
  await submit("应用检索式并检索");
  assert.notEqual(queries[1].exploration?.mode, "formula");
  assert.match(queries[1].formula, /H01M/);
});
