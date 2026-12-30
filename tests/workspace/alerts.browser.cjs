const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("全局通知、表单校验和反馈弹窗共用 Alert", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    viewport: { width: 1240, height: 800 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const empty = route => route.fulfill({ json: { items: [] } });
  const history = "**/api/agent/conversations?summary=1";
  await page.route(history, empty);
  await page.route("**/api/agent/disclosures", empty);
  const button = name => page.getByRole("button", { name, exact: true });
  const errorAlert = '[data-sonner-toast] [data-slot="alert"][data-tone="error"][role="alert"]';
  const mobile = { width: 375, height: 720 };
  const fits = locator => locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && el.scrollWidth <= el.clientWidth;
  });

  await t.test("加载失败时通知在页头下方，桌面和手机均可关闭", async () => {
    const fail = route => route.fulfill({ status: 503, json: { error: "测试" } });
    await page.route(history, fail);
    const notice = page.locator(errorAlert).filter({ hasText: "无法读取历史对话" }).first();
    for (const viewport of [page.viewportSize(), mobile]) {
      await page.setViewportSize(viewport);
      await page.goto("/qa");
      await notice.waitFor();
      assert.ok(await fits(notice));
      const rect = await notice.boundingBox();
      assert.ok(rect.y >= 60 && rect.x + rect.width >= viewport.width - 32, JSON.stringify(rect));
      await button("关闭提醒").first().click();
      await notice.waitFor({ state: "hidden" });
    }
    await page.unroute(history, fail);
  });

  await t.test("回答中途失败时保留已有正文，错误只通过 Toast 展示一次", async () => {
    await page.route("**/api/agent/chat", route => route.fulfill({
      contentType: "text/event-stream",
      body: [
        { type: "text-delta", content: "已生成的**第一段**" },
        { type: "error", message: "模拟网络中断" },
      ].map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
    }));
    await page.goto("/qa");
    await page.getByLabel("专利问题").fill("这是一条测试提问");
    await button("发送").click();
    const answer = page.locator("[data-answer-body]");
    await page.locator(errorAlert).filter({ hasText: "请求未完成：模拟网络中断" }).waitFor();
    assert.equal(await answer.locator("strong").textContent(), "第一段");
    assert.equal(await page.locator(errorAlert).count(), 1);
  });

  await page.setViewportSize(mobile);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/report");
  await t.test("关键词超限时显示关联的错误提醒，修正后移除", async () => {
    await button("输入关键词").click();
    const input = page.getByLabel("检索关键词");
    const words = Array.from({ length: 21 }, (_, i) => "温度" + i);
    await input.fill(words.join("、"));
    const alert = page.locator(errorAlert).filter({ hasText: "20 个关键词" });
    await alert.waitFor();
    assert.ok(await fits(alert));
    assert.equal(await input.getAttribute("aria-invalid"), "true");
    assert.ok((await input.getAttribute("aria-describedby")).split(" ").includes(await alert.getAttribute("id")));
    await input.fill(words.slice(0, 20).join("、"));
    await alert.waitFor({ state: "detached" });
    assert.equal(await input.getAttribute("aria-invalid"), "false");
  });

  await t.test("弹窗内长错误可换行，重试成功后显示回执", async () => {
    let attempts = 0;
    await page.route("**/api/feedback", route => route.fulfill(++attempts === 1
      ? { status: 422, json: { error: "模拟提交失败" + "ABC".repeat(100) } }
      : { json: { id: "TEST-100123" } }));
    await button("意见反馈").click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill("这是一条测试反馈");
    await button("提交反馈").click();
    const failure = page.locator(errorAlert);
    await failure.waitFor();
    assert.match(await failure.textContent(), /模拟提交失败/);
    assert.ok(await fits(failure));
    assert.ok(await fits(dialog));
    await button("提交反馈").click();
    const success = page.locator('[data-sonner-toast] [data-slot="alert"][data-tone="success"][role="status"]');
    await success.waitFor();
    assert.match(await success.textContent(), /反馈已收到.*TEST-100123/);
    await failure.waitFor({ state: "detached" });
    assert.equal(attempts, 2);
  });
  assert.deepEqual(errors, []);
});

test("多条提醒纵向排列，重复提醒合并，展开和关闭后自动重排", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const toasts = page.locator("[data-sonner-toast]");
  const stack = page.locator("[data-sonner-toaster]");
  let confirmation = false;
  let issues = ["权利要求甲", "权利要求乙", "权利要求乙"];
  const checkLayout = async count => {
    await page.waitForFunction(n => document.querySelectorAll('[data-sonner-toast][data-mounted=true]').length === n, count);
    const boxes = await toasts.evaluateAll(nodes => nodes.map(el => {
      const box = el.querySelector("[data-slot=alert]").getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, width: box.width, opacity: getComputedStyle(el).opacity };
    }));
    assert.equal(boxes.length, count);
    for (let i = 0; i < count; i++) {
      assert.ok(boxes[i].width > 100 && boxes[i].opacity !== "0");
      if (i) assert.ok(boxes[i].top >= boxes[i - 1].bottom + 4, JSON.stringify(boxes));
    }
  };
  await page.route("**/api/agent/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/reports/workspace")) return route.fulfill({json:{revision:1}});
    if (url.searchParams.get("conversationId") === "notice") {
      return route.fulfill({ json: { report: {
        id: "notice", workflowRunId: "r", conversationId: "notice", currentStage: "classification-review",
        status: "awaiting_approval", pendingApproval: { kind: "classification-review", data: [] },
        state: { disclosure: { technicalSolution: "电池冷却结构" }, classifications: [],
          generatedFormula: "电池 AND 冷却", claimParseIssues: issues,
          agentTargetClassifications: confirmation
            ? { method: "ABC", evidenceOnly: true, outputs: [], pendingParts: [{ id: "P1", reason: "需要核对", featureIds: ["F1"] }] }
            : undefined,
          retrievalWarnings: ["检索范围有待确认", "多项条件待核对".repeat(25)],
          excludedSearchPatents: [{id: "d1", title: "电池盖", reason: "该方案与待核对的特征没有技术关联。"}],
        },
      } } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/report?conversationId=notice");
  await toasts.nth(2).waitFor();
  await page.waitForTimeout(300);
  await checkLayout(3);
  await stack.getByText("检索待核对项（2）").click();
  await stack.getByText("权利要求解析异常（2）").click();
  await checkLayout(3);
  await page.setViewportSize({ width: 375, height: 640 });
  await checkLayout(3);
  assert.ok(await stack.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
  await toasts.nth(1).getByLabel("关闭提醒").click();
  await checkLayout(2);
  confirmation = true;
  await page.reload();
  await stack.getByText("权利要求解析异常（2）").waitFor();
  await checkLayout(3);
  issues = [];
  await page.reload();
  await stack.getByText("检索待核对项（2）").waitFor();
  await checkLayout(2);
  assert.equal(await stack.getByText(/权利要求解析异常/).count(), 0);
  await page.goto("/report");
  await page.getByRole("tab", { name: "生成报告" }).click();
  const input = page.locator("#report-numbers");
  for (const n of ["CN1", "CN1", "CN2", "CN3", "CN4"]) {
    await input.fill(n);
    await input.press("Control+Enter");
  }
  await toasts.nth(3).waitFor();
  await page.waitForTimeout(300);
  await checkLayout(4);
  assert.equal(await toasts.filter({hasText:"CN1"}).count(), 1);
});

test("错误提示悬停期间保持可读，移开后按剩余时间淡出，校验仍然有效", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  await page.route("**/api/agent/**", route => route.fulfill({ json: { items: [] } }));
  await page.goto("/report");
  await page.getByRole("button", { name: "输入关键词" }).click();
  const input = page.getByLabel("检索关键词");
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "20 个关键词" });
  await input.fill(Array.from({ length: 21 }, (_, i) => "温度" + i).join("、"));
  await notice.waitFor();
  await page.waitForTimeout(1200);
  await notice.locator('[data-slot="alert"]').hover();
  await page.waitForTimeout(2600);
  assert.equal(await notice.getAttribute("data-removed"), "false");
  assert.equal(await notice.evaluate(el => getComputedStyle(el).opacity), "1");
  assert.equal(await notice.evaluate(el => getComputedStyle(el).transitionProperty), "opacity");
  await page.mouse.move(0, 0);
  await notice.waitFor({ state: "detached", timeout: 2000 });
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  const description = page.locator("#formula-source-error");
  assert.ok(await description.isHidden());
  assert.match(await description.textContent(), /20 个关键词/);
  assert.ok(await page.getByRole("button", { name: "生成检索式", exact: true }).isDisabled());
  await input.fill("温度");
  await description.waitFor({ state: "detached" });
});
