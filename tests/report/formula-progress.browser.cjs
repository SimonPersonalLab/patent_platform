const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const text = "电池两端装有温度传感器，控制器按两端温差调整水泵转速。";
const plan = {
  mode: "feature-semantic", preparationStage: "queries",
  features: [{ id: "F1", text, synonyms: [] }],
  routes: [{ id: "R1", featureId: "F1", purpose: "SEMANTIC", keywords: ["电池"], ipcCodes: [] }],
};
const prepared = {
  disclosure: { technicalSolution: text }, retrievalPlan: plan,
  strategy: { topic: "电池冷却", ipcCodes: [], keywords: ["电池"] },
};

// 按请求控制返回时间，验证准备、保存和轮询时技术方案仍然可见。
test("技术方案说明下方的加载提示跟随请求和后台状态，成功或失败时退出", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const workspace = async (t, options = {}) => {
    const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", ...options });
    t.after(() => page.close());
    page.setDefaultTimeout(10000);
    const empty = route => route.fulfill({ json: { items: [] } });
    await page.route("**/api/agent/reports/workspace", route => route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } }));
    await page.route("**/api/agent/conversations?summary=1", empty);
    await page.route("**/api/agent/disclosures", empty);
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const progress = page.locator('[data-loading="true"]');
    const checkProgress = async (title, standalone = false) => {
      await page.getByRole("status", { name: title }).waitFor();
      assert.equal(await progress.count(), 1);
      assert.equal(await dialog.count(), 0);
      assert.equal(await progress.locator("svg").count(), 1);
      assert.equal(await page.getByRole("progressbar").count(), 0);
      if (!standalone) {
        const heading = await page.locator("#formula-source").boundingBox();
        const bar = await progress.boundingBox();
        const surface = await page.locator(".input-surface").boundingBox();
        assert.ok(bar.y > heading.y + heading.height && bar.y + bar.height <= surface.y);
        assert.ok(Math.abs(bar.x - surface.x) < 1 && Math.abs(bar.width - surface.width) < 1);
      }
      assert.equal(await page.locator("button").filter({ hasText: "取消" }).count(), 0);
      await page.keyboard.press("Escape");
      assert.ok(await progress.isVisible());
    };
    return { page, button, progress, checkProgress };
  };

  await t.test("生成后一直显示到检索式可编辑，加载图标有动画", async t => {
    const { page, button, progress, checkProgress } = await workspace(t);
    const prepare = Promise.withResolvers(), save = Promise.withResolvers(), confirm = Promise.withResolvers();
    const report = { id: "report", workflowRunId: "run", conversationId: "test", state: prepared };
    await page.route("**/api/agent/patent-search-strategy", async route => {
      await prepare.promise;
      await route.fulfill({ json: prepared });
    });
    await page.route("**/api/agent/reports", async route => {
      await save.promise;
      await route.fulfill({ json: {
        conversation: { id: "test" }, report: { ...report, status: "active", currentStage: "prepare-report-strategy" },
      } });
    });
    const poll = "**/api/agent/reports?conversationId=test";
    await page.route(poll, async route => {
      await confirm.promise;
      await route.fulfill({ json: { report: {
        ...report, currentStage: "strategy", status: "awaiting_approval", pendingApproval: { kind: "strategy", data: prepared },
      } } });
    });
    await page.goto("/report");
    await page.getByLabel("技术方案文本").fill(text);
    await button("生成检索式").click();
    await checkProgress("正在处理技术方案和检索式…");
    assert.ok(await progress.locator("svg").evaluate(el => el.getAnimations().length > 0));
    prepare.resolve();
    await checkProgress("正在保存检索方案…");
    const requested = page.waitForRequest(poll);
    save.resolve();
    await requested;
    await checkProgress("正在保存检索方案…");
    assert.equal(await page.getByLabel("技术方案文本").inputValue(), text);
    assert.ok(await page.getByLabel("技术方案文本").isDisabled());
    confirm.resolve();
    await progress.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "检索式", exact: true }).waitFor();
    assert.ok(await button("生成检索式").isEnabled());
  });

  for (const mode of ["file", "keywords", "features"]) {
    await t.test(mode + " 小屏和减少动态效果，失败后保留输入", async t => {
      const { page, button, progress, checkProgress } = await workspace(t, {
        viewport: { width: 375, height: 720 }, reducedMotion: "reduce", colorScheme: "dark",
      });
      const finish = Promise.withResolvers();
      const api = mode === "keywords" ? "**/api/agent/reports" : "**/api/agent/patent-search-strategy";
      await page.route(api, async route => {
        await finish.promise;
        await route.fulfill({ status: 422, json: { error: "测试材料处理失败" } });
      });
      await page.goto(mode === "features" ? "/patent-search-formula" : "/report");
      if (mode === "file") {
        await button("上传交底书").click();
        await page.locator("#report-disclosure-file").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
      } else if (mode === "keywords") {
        await button("输入关键词").click();
        await page.getByLabel("检索关键词").fill("温度传感器");
      } else {
        await page.getByRole("radio", { name: "输入文本" }).check();
        await page.getByRole("textbox", { name: /技术方案文本/ }).fill(text);
      }
      const submit = button(mode === "features" ? "开始提取技术特征" : "生成检索式");
      await submit.click();
      await checkProgress({
        file: "正在处理技术方案和检索式…", keywords: "正在组合关键词并推荐 IPC 分类号…", features: "正在提取技术特征…",
      }[mode], mode === "features");
      assert.equal(await progress.evaluate(el => el.firstElementChild.getAnimations().length), 0);
      finish.resolve();
      await progress.waitFor({ state: "hidden" });
      await page.getByText("测试材料处理失败", { exact: true }).waitFor();
      assert.ok(await submit.isEnabled());
      if (mode !== "features") assert.ok(await button("检索式").isDisabled());
    });
  }
});
