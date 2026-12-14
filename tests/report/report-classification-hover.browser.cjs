const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("复核文献时按篇悬停、键盘或触屏查看分类说明，修改类型保持独立", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    hasTouch: true, viewport: { width: 1360, height: 850 },
  });
  page.setDefaultTimeout(8000);
  const issues = [];
  page.on("pageerror", err => issues.push(err.message));
  const row = (id, title, result) => ({
    patent: { id, title, docNumber: "CN21248536" + id + "U", kind: "U" },
    classification: { category: "A", featureMappings: [], ...result,
      comparisonSummary: { similarities: "均采用温度传感器。", differences: "冷却流量的调节方式不同。" } },
  });
  const rows = [
    row("1", "电池冷却控制装置", {
      category: "REVIEW_REQUIRED", candidateCategory: "X", judgmentPath: "X_NOVELTY",
      ruleValidation: { status: "REVIEW_REQUIRED", errors: ["需要核对传感器的安装位置。"] },
      decisionAudit: { verificationReason: "文献说明了温差检测，尚未明确水泵转速的调节方式。" },
    }),
    row("2", "电池模组散热结构", { ruleValidation: { status: "PASS", errors: [] } }),
    row("3", "温度检测电路", {
      ruleValidation: { status: "PASS", errors: [] },
      decisionAudit: { verificationReason: "检测电路的连接方式仍需核对。".repeat(15) },
    }),
  ];
  const report = { id: "review", conversationId: "history", workflowRunId: "run", currentStage: "classification-review",
    status: "awaiting_approval", state: { directReport: true, classifications: rows },
    pendingApproval: { kind: "classification-review", data: rows } };
  await page.route("**/api/agent/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/reports")) return route.fulfill({ json: { report } });
    if (path.endsWith("/workspace")) return route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/report?conversationId=history");
  const trigger = title => page.getByRole("button", { name: "修改类型，查看《" + title + "》的分类说明" });
  const help = trigger(rows[0].patent.title);
  const card = page.locator('[data-slot="hover-card-content"]');
  const select = page.getByRole("combobox", { name: "电池冷却控制装置的专利类型" });
  await help.waitFor();
  assert.equal(await trigger(rows[1].patent.title).count(), 0);
  assert.doesNotMatch(await page.getByRole("table").innerText(), /模型候选|待核对事项|复核理由/);
  const bounds = await select.boundingBox();
  await help.hover();
  await card.getByText("需要核对传感器的安装位置。").waitFor();
  assert.match(await card.innerText(), /模型候选：X（新颖性）/);
  assert.match(await card.innerText(), /尚未明确水泵转速/);
  assert.equal(await help.getAttribute("aria-describedby"), await card.getAttribute("id"));
  assert.deepEqual(await select.boundingBox(), bounds);
  await card.hover();
  await page.mouse.move(0, 0);
  await card.waitFor({ state: "hidden" });
  await help.focus();
  await card.waitFor();
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "hidden" });
  await select.click();
  await page.getByRole("option", { name: "Y", exact: true }).click();
  assert.equal(await select.textContent(), "Y");

  const longHelp = trigger(rows[2].patent.title);
  await page.setViewportSize({ width: 900, height: 390 });
  await longHelp.scrollIntoViewIfNeeded();
  await longHelp.focus();
  await card.waitFor();
  await longHelp.press("ArrowDown");
  await page.waitForFunction(() => document.querySelector('[data-slot="hover-card-content"]')?.scrollTop > 0);
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 375, height: 812 });
  await longHelp.tap();
  await card.waitFor();
  assert.match(await card.innerText(), /检测电路的连接方式/);
  assert.doesNotMatch(await card.innerText(), /水泵转速/);
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().left >= 0 &&
    el.getBoundingClientRect().right <= window.innerWidth));
  await page.touchscreen.tap(5, 5);
  await card.waitFor({ state: "hidden" });
  assert.deepEqual(issues, []);
});
