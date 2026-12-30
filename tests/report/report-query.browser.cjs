const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const sample = "(((\"激光雷达\" OR \"IMU\") AND \"二维地图\" AND \"地图更新\" AND \"静态障碍物\")) OR ((\"地图编辑\" AND \"静态障碍物\" AND \"机器人起始位置\" AND \"撤销与重做\")) OR ((\"滤波\" AND \"路径平滑\" AND \"传感器误差\" AND \"地图误差\" AND \"地图精度\")) OR ((\"地图质量\" AND \"精度\" AND \"完整性\" AND \"一致性\" AND \"质量检测报告\")) OR ((\"图形化界面\" AND \"地图实时显示\" AND \"静态障碍物\" AND \"机器人路径\")) OR ((\"实时建图\" AND \"激光雷达\" AND \"IMU\" AND \"ROS操作系统\"))";

test("专利检索输入与分组编辑在同一处完成", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", reducedMotion: "reduce", viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(10000);
  const errors = [], submissions = [];
  page.on("pageerror", error => errors.push(error.message));
  const empty = route => route.fulfill({ json: { items: [] } });
  await page.route("**/api/agent/reports/workspace", route => route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } }));
  await page.route("**/api/agent/conversations?summary=1", empty);
  await page.route("**/api/agent/disclosures", empty);
  await page.route("**/api/agent/reports", route => {
    submissions.push(route.request().postDataJSON().manualSearch);
    return route.fulfill({ status: 422, json: { error: "已截获检索请求" } });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const menu = text => page.getByRole("menuitemradio").filter({ hasText: text });
  const text = page.locator("#manual-query");
  const rows = page.getByRole("list", { name: "检索条件组" }).getByRole("listitem");
  const input = page.getByRole("dialog").getByRole("textbox");
  const trigger = page.getByRole("button", { name: /^高级筛选/ });
  const search = button("检索专利");
  const clear = button("清空条件");
  const checkActions = async () => {
    const [reset, filter, submit] = await Promise.all([clear, trigger, search].map(item => item.boundingBox()));
    const surface = await page.locator(".input-surface").boundingBox();
    assert.ok(reset.y >= surface.y + surface.height && submit.y >= surface.y + surface.height, "操作区在输入框外的下方");
    assert.equal(await page.locator('.input-surface [aria-label="检索操作"]').count(), 0);
    const actions = await page.getByRole("group", { name: "检索操作", exact: true }).boundingBox();
    const icon = await clear.locator("svg").boundingBox();
    assert.ok(Math.abs(icon.x - actions.x) <= 9, "清空图标与输入区左边缘对齐");
    assert.ok(Math.abs(submit.x + submit.width - actions.x - actions.width) <= 1, "检索按钮靠右");
    assert.ok(reset.x + reset.width < filter.x && filter.x + filter.width < submit.x, "清空、筛选与检索从左到右留有间隔");
    assert.ok(Math.abs(reset.y - filter.y) < 1 && Math.abs(filter.y - submit.y) < 1, "检索操作同行对齐");
    assert.equal(reset.height, filter.height);
    assert.equal(filter.height, submit.height);
  };
  const nextFrame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.goto("/report");
  await page.getByRole("tab", { name: "专利检索" }).click();

  await t.test("未检索时结果入口不可用，填写条件不会自动提交", async () => {
    await text.waitFor();
    const results = button("专利检索结果");
    assert.equal(await button("去生成检索式").count(), 0);
    assert.ok(await results.isDisabled());
    assert.equal(await clear.innerText(), "");
    assert.equal(await clear.isDisabled(), true);
    assert.equal(await text.locator("..").locator(":scope > svg").count(), 0);
    await text.fill(sample);
    assert.ok(await results.isDisabled());
    assert.equal(await text.inputValue(), sample);
    assert.equal(submissions.length, 0);
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await nextFrame();
      await checkActions();
      // 窄屏调整宽度时，浏览器可能滚动到输入光标处。同一帧读取两者的坐标。
      const gap = await text.evaluate(input => {
        const reset = input.closest("section").querySelector('[aria-label="清空条件"]');
        return reset.getBoundingClientRect().top - input.getBoundingClientRect().bottom;
      });
      assert.ok(gap >= 0, `按钮位于正文下方 ${width}，实际间距 ${gap}px`);
    }
  });

  await t.test("六组长式可分组、批量切换、修改单处关系，查看原文后仍可撤销和重做", async () => {
    await button("分组编辑").click();
    assert.equal(await rows.count(), 6);
    assert.equal(await text.count(), 0);
    await button("全部组 AND").click();
    await button("第 1 组第 1 处逻辑关系，OR").click();
    await menu("排除后项").click();
    await button("文本编辑").click();
    assert.equal(await text.inputValue(), sample.replaceAll(")) OR ((", ")) AND ((").replace('OR "IMU"', 'AND NOT "IMU"'));
    await button("分组编辑").click();
    await button("撤销").click();
    await button("第 1 组第 1 处逻辑关系，OR").waitFor();
    await button("重做").click();
    await button("第 1 组第 1 处逻辑关系，AND NOT").waitFor();
    await button("撤销").click();
    await button("撤销").click();
    await button("文本编辑").click();
    assert.equal(await text.inputValue(), sample);
  });

  await t.test("增删词和整组、修改重复词、批量调整组内关系，窄屏不溢出", async () => {
    await button("分组编辑").click();
    await rows.nth(1).getByRole("button", { name: "静态障碍物", exact: true }).click();
    await input.fill("固定障碍物");
    await input.press("Enter");
    await button("固定障碍物").waitFor();
    assert.equal(await button("静态障碍物").count(), 2);
    await button("第 2 组添加检索词").click();
    await input.fill("里程计");
    await button("添加").click();
    await button("里程计").click();
    await button("移除").click();
    assert.equal(await button("里程计").count(), 0);
    await button("第 1 组更多操作").click();
    await page.getByRole("menuitem", { name: "满足任一 OR" }).click();
    await button("第 1 组第 2 处逻辑关系，OR").waitFor();
    await button("撤销").click();
    await button("添加条件组").click();
    await input.fill("定位误差");
    await button("添加").click();
    assert.equal(await rows.count(), 7);
    await button("第 7 组更多操作").click();
    await page.getByRole("menuitem", { name: "移除本组" }).click();
    assert.equal(await rows.count(), 6);
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await nextFrame();
      assert.ok(await page.locator(".report-canvas, .input-surface, ol[aria-label='检索条件组']").evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth)), `分组在 ${width} 宽度溢出`);
    }
    await button("文本编辑").click();
    assert.equal(await text.inputValue(), sample.replace('"地图编辑" AND "静态障碍物"', '"地图编辑" AND "固定障碍物"'));
  });

  await t.test("提交修改后的检索式，清空按钮同时清空筛选，非法式保留原文", async () => {
    await trigger.click();
    await page.getByLabel("申请人", { exact: true }).fill("测试企业");
    await button("应用筛选").click();
    const edited = await text.inputValue();
    await button("分组编辑").click();
    const preview = await page.locator('[aria-label="化简预览"]').innerText();
    assert.equal((preview.match(/"静态障碍物"/g) || []).length, 1);
    assert.match(preview, /"静态障碍物" AND .*"地图更新".* OR .*"机器人路径"/);
    assert.match(preview, /"地图编辑" AND "固定障碍物"/);
    for (const width of [320, 375, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await nextFrame();
      await checkActions();
    }
    await Promise.all([page.waitForResponse("**/api/agent/reports"), search.click()]);
    assert.ok(await button("专利检索结果").isDisabled());
    assert.equal(submissions[0].formula, preview);
    assert.equal(submissions[0].applicant, "测试企业");
    await button("文本编辑").click();
    assert.equal(await text.inputValue(), edited);
    await clear.click();
    assert.equal(await text.inputValue(), "");
    assert.equal(await page.getByRole("list", { name: "当前筛选条件" }).count(), 0);
    assert.ok(await search.isDisabled());
    await text.fill('("未闭合" AND "括号"');
    await button("分组编辑").click();
    await page.locator("#manual-query-issue").waitFor();
    assert.equal(await text.inputValue(), '("未闭合" AND "括号"');
    await text.fill("CN212485369U");
    assert.ok(await button("分组编辑").isDisabled());
    await Promise.all([page.waitForResponse("**/api/agent/reports"), text.press("Control+Enter")]);
    assert.equal(submissions[1].docNumber, "CN212485369U");
    assert.equal(submissions[1].formula, undefined);
  });
  await t.test("生成多组检索式后默认文本编辑，手动切换分组后仍可还原原文", async () => {
    const features = ["温差调速", "冷却液回路"].map((text, index) => ({ id: "F" + index, text, synonyms: [] }));
    const state = {
      strategy: { topic: "电池液冷", keywords: ["温差调速"] },
      retrievalPlan: { mode: "feature-semantic", preparationStage: "queries", features,
        routes: features.map(({ id, text }) => ({ id: "R" + id, purpose: "SEMANTIC", featureId: id, keywords: [text], ipcCodes: [] })),
      },
    };
    await page.route("**/api/agent/reports?conversationId=grouped", route => route.fulfill({ json: { report: {
      id: "generated", conversationId: "grouped", workflowRunId: "r", currentStage: "strategy", status: "awaiting_approval",
      state, pendingApproval: { kind: "strategy", data: state },
    } } }));
    await page.goto("/report?conversationId=grouped");
    await button("生成检索式").click();
    assert.equal(await button("文本编辑").getAttribute("aria-pressed"), "true");
    assert.equal(await button("分组编辑").getAttribute("aria-pressed"), "false");
    assert.equal(await text.inputValue(), '"温差调速" OR "冷却液回路"');
    await button("分组编辑").click();
    await rows.nth(1).waitFor();
    assert.equal(await button("分组编辑").getAttribute("aria-pressed"), "true");
    await button("全部组 AND").click();
    const vectors = page.getByRole("group", { name: "语义检索输入" });
    assert.deepEqual(await vectors.getByRole("textbox").evaluateAll(inputs => inputs.map(el => el.value)), ["温差调速", "冷却液回路"]);
    assert.match(await vectors.innerText(), /AND/);
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await nextFrame();
      await checkActions();
      const restore = await button("使用生成的检索式").boundingBox();
      const reset = await clear.boundingBox(), filter = await trigger.boundingBox();
      assert.ok(restore.y + restore.height <= reset.y ||
        (restore.x >= reset.x + reset.width && restore.x + restore.width <= filter.x), "还原入口不挤占清空和筛选操作");
    }
    await button("使用生成的检索式").click();
    assert.equal(await text.inputValue(), '"温差调速" OR "冷却液回路"');
  });
  assert.deepEqual(errors, []);
});
