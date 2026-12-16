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
