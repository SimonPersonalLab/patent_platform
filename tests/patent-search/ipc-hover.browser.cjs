const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 只模拟历史报告，分类路径通过开发服务读取项目的 IPC 字典。
test("检索时可以悬停、键盘浏览及触屏查看 IPC 完整路径，预览只显示检索式", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", hasTouch: true, viewport: { width: 1280, height: 860 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const empty = route => route.fulfill({ json: { items: [] } });
  await page.route("**/api/agent/reports/workspace", route => route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } }));
  await page.route("**/api/agent/conversations?summary=1", empty);
  await page.route("**/api/agent/disclosures", empty);
  const code = "H01M10/0525";
  const trigger = page.getByRole("button", { name: code + " 中文含义", exact: true });
  const card = page.locator('[data-slot="hover-card-content"]');
  const checkPath = async () => {
    await card.getByText("电气元件", { exact: true }).waitFor();
    assert.deepEqual(await card.locator("li .font-mono").allTextContents(),
      ["H", "H01", "H01M", "H01M10/00", "H01M10/05", "H01M10/052", code]);
    assert.match(await card.locator('[aria-current="true"]').innerText(), /锂离子电池/);
    assert.equal(await trigger.getAttribute("aria-describedby"), await card.getAttribute("id"));
  };
  await page.goto("/patent-search");
  const input = page.getByRole("textbox", { name: "IPC 分类号", exact: true });
  await input.fill(code + "、H01M");
  await input.blur();
  await trigger.hover();
  await checkPath();
  await card.hover();
  await page.mouse.move(0, 0);
  await card.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 900, height: 390 });
  await trigger.focus();
  await checkPath();
  await trigger.press("ArrowDown");
  await page.waitForFunction(() => document.querySelector('[data-slot="hover-card-content"]')?.scrollTop > 0);
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "hidden" });

  const strategy = {
    strategy: { topic: "电池测试", keywords: ["电池"] },
    retrievalPlan: {
      mode: "feature-semantic", preparationStage: "queries",
      features: [{ id: "F1", text: "电池模组", synonyms: [] }],
      routes: [{ id: "R1", featureId: "F1", purpose: "SEMANTIC", keywords: ["电池"], ipcCodes: [code] }],
    },
  };
  await page.route("**/api/agent/reports?conversationId=formula", route => route.fulfill({
    json: { report: { id: "formula", conversationId: "formula", workflowRunId: "run", currentStage: "strategy",
      status: "awaiting_approval", state: strategy, pendingApproval: { kind: "strategy", data: strategy } } },
  }));
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/report?conversationId=formula");
  await page.getByRole("button", { name: "编辑检索条件" }).click();
  await page.getByRole("tab", { name: "IPC 分类号" }).click();
  const codeChoice = page.getByRole("checkbox", { name: "F1 限定 IPC " + code });
  await codeChoice.check();
  await trigger.click();
  await checkPath();
  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  await card.waitFor({ state: "hidden" });
  await codeChoice.uncheck();
  const formula = page.locator('[aria-label$=" 检索式"][readonly]');
  assert.doesNotMatch(await formula.inputValue(), /H01M/);
  await page.setViewportSize({ width: 375, height: 812 });
  await codeChoice.check();
  const types = page.getByRole("group", { name: "检索式类型" });
  await types.getByRole("checkbox", { name: "关键词 + IPC" }).check();
  await types.getByRole("checkbox", { name: "仅关键词" }).uncheck();
  await types.getByRole("checkbox", { name: "仅 IPC" }).uncheck();
  assert.equal(await formula.count(), 1);
  assert.equal(await formula.inputValue(), '("电池") AND (' + code + ")");
  await trigger.tap();
  await checkPath();
  assert.ok(await card.evaluate(el => el.scrollWidth === el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth));
  await page.touchscreen.tap(5, 5);
  await card.waitFor({ state: "hidden" });

  const state = {
    disclosure: { inventionName: "电池测试" }, generatedFormula: '"电池" AND ' + code,
    evaluationConfirmation: { proposalName: "电池测试", isUsedOnProduct: true, isStandardEssentialPatent: false },
    evaluation: { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" },
    manualSearch: { applicant: "筛选内容", kind: "U" }, classifications: [], conclusion: "测试结论",
  };
  await page.route("**/api/agent/reports?conversationId=history", route => route.fulfill({
    json: { report: { id: "report", conversationId: "history", workflowRunId: "run", currentStage: "completed", status: "completed", state } },
  }));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/report?conversationId=history");
  const search = page.getByRole("region", { name: "检索信息" });
  await search.getByText(state.generatedFormula, { exact: true }).waitFor();
  assert.match(await search.innerText(), /申请人 筛选内容.*实用新型/);
  assert.doesNotMatch(await search.innerText(), /IPC\/CPC/);
  assert.equal(await trigger.count(), 0);
  assert.equal(await page.getByRole("button", { name: "下载 Word 文件" }).count(), 1);
  await page.getByRole("button", { name: "提案评估", exact: true }).click();
  await page.getByText("提案评估（根据已确认事实自动计算）").waitFor();
  assert.deepEqual(errors, []);
});
