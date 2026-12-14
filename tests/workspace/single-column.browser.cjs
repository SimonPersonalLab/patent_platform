const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 使用虚构的会话和报告，仅检查页面行为，不上传文件或启动真实检索。
test("单栏检索工作区与问答历史", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: "http://127.0.0.1:3000", reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const conversation = { id: "demo-chat", type: "qa", title: "温差控制问题", updatedAt: "2026-12-13" };
  const summary = [conversation, { ...conversation, id: "demo-formula", type: "report", title: "电池冷却结构" }];
  await page.route("**/api/agent/conversations?summary=1", route => route.fulfill({ json: { items: summary } }));
  await page.route("**/api/agent/disclosures", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/agent/conversations/demo-chat", route => route.fulfill({ json: { conversation, messages: [
    { id: "q", role: "user", content: "如何检索温差控制？" },
    { id: "a", role: "assistant", content: "可以检索**进出口温差**和**泵速调节**。" },
  ] } }));
  const button = name => page.getByRole("button", { name, exact: true });
  const filters = page.getByRole("button", { name: /^高级筛选/ });
  await page.goto("/report");
  await t.test("侧栏搜索位于折叠按钮左侧，跨目录匹配，Escape 恢复", async () => {
    const search = button("搜索历史记录");
    assert.ok((await search.boundingBox()).x < (await button("收起菜单").boundingBox()).x);
    await search.click();
    const query = page.getByRole("searchbox", { name: "搜索历史记录" });
    await query.fill("温差");
    await page.getByText(conversation.title, { exact: true }).waitFor();
    await query.press("Escape");
    await search.waitFor();
    assert.equal(await query.count(), 0);
  });

  await t.test("小屏输入不遮挡，筛选条件可取消、校验、应用与重置", async () => {
    for (const width of [320, 360, 375, 390, 640, 768, 880, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction(expected => innerWidth === expected, width);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const last = await button("输入关键词").boundingBox();
      const clear = await button("清空文本").boundingBox();
      assert.ok(last.x + last.width <= clear.x, `输入方式与清空操作重叠 ${width} ${last.x + last.width} > ${clear.x}`);
    }
    assert.equal(await page.getByText(/填入示例|查看示例|近期检索任务/).count(), 0);
    await page.getByRole("tab", { name: "专利检索" }).click();
    await filters.click();
    const dialog = page.getByRole("dialog", { name: "高级筛选" });
    const applicant = dialog.getByLabel("申请人", { exact: true });
    await applicant.fill("临时输入");
    await button("取消").click();
    await filters.click();
    assert.equal(await applicant.inputValue(), "");
    await applicant.fill("申请人甲");
    await dialog.getByLabel("公开号", { exact: true }).fill("CN107834116B");
    await dialog.getByLabel("申请日（起始）").fill("2025-01-01");
    await dialog.getByLabel("申请日（结束）").fill("2024-12-31");
    await dialog.getByRole("alert").waitFor();
    assert.ok(await button("应用筛选").isDisabled());
    await dialog.getByLabel("申请日（结束）").fill("2025-12-31");
    await dialog.getByLabel("公开日期（起始）").fill("2025-01-01");
    await dialog.getByLabel("公开日期（结束）").fill("2026-12-31");
    await dialog.getByLabel("专利类型").selectOption("I");
    await dialog.getByLabel("排序方式").selectOption("pub_date_desc");
    await button("应用筛选").click();
    const current = page.getByRole("list", { name: "当前筛选条件" });
    await current.waitFor();
    assert.equal(await current.getByRole("listitem").count(), 6);
    assert.match(await current.innerText(), /申请人甲/);
    await filters.click();
    await button("重置").click();
    await button("应用筛选").click();
    await current.waitFor({ state: "hidden" });
  });

  await t.test("各特征展开，原文来自交底书，添加与检索方式相互独立", async () => {
    await page.setViewportSize({width: 1440, height: 920});
    const raw = "原文材料：根据进出口温度差调整水泵转速并控制冷却支路流量。";
    const features = ["温差调速", "流量控制"].map((text, i) => ({ id: "F" + i, text, synonyms: [] }));
    const routes = features.map(({ id, text }) => ({
      id: "route" + id, featureId: id, purpose: "SEMANTIC", keywords: [text], ipcCodes: ["H01M10/613"],
    }));
    const state = {
      disclosure: { technicalSolution: "提取的技术方案", sourceBlocks: [{ id: "p1", text: raw, locator: "第一页" }] },
      strategy: { topic: "动力电池液冷回路温差调速控制", keywords: ["水泵"] },
      retrievalPlan: { mode: "feature-semantic", preparationStage: "queries", features, routes },
    };
    await page.route("**/api/agent/reports?conversationId=demo-formula", route => route.fulfill({ json: { report: {
      id: "r", conversationId: "demo-formula", workflowRunId: "w", currentStage: "strategy",
      status: "awaiting_approval", state, pendingApproval: { kind: "strategy", data: state },
    } } }));
    await page.goto("/report?conversationId=demo-formula");
    const modes = page.getByRole("combobox", { name: /检索方式/ });
    await modes.nth(1).waitFor();
    const source = button("查看方案原文").first();
    const add = button("添加关键词").first();
    const addIpc = button("添加 IPC").first();
    const topic = page.getByLabel("检索主题", { exact: true });
    const feature = page.locator('details[id^="feature-query-"]').first();
    const heading = feature.locator("summary > span > span").first();
    const queryHeading = feature.getByRole("heading", { name: /关键词与检索式/ });
    const style = el => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight];
    assert.deepEqual(await heading.evaluate(style), await queryHeading.evaluate(style));
    assert.ok((await source.boundingBox()).y < (await add.boundingBox()).y);
    assert.ok((await add.boundingBox()).x < (await addIpc.boundingBox()).x);
    for (const width of [320, 360, 375, 640, 768, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await topic.inputValue(), state.strategy.topic);
      assert.ok(await topic.evaluate(el => el.scrollWidth <= el.clientWidth), `检索主题横向溢出 ${width}`);
      assert.ok(await feature.evaluate(el => el.scrollWidth <= el.clientWidth), `特征卡横向溢出 ${width}`);
    }
    await source.click();
    await page.getByRole("dialog").getByText(raw).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await feature.evaluate(el => el.open));
    await add.click();
    await page.getByPlaceholder("输入关键词，多个词用逗号分隔").fill("转速");
    await button("确认添加").click();
    await modes.first().selectOption("keywords_ipc");
    const expressions = page.locator('textarea[aria-label$=" 检索式"]');
    assert.match(await expressions.first().inputValue(), /转速.*H01M/);
    await modes.first().selectOption("ipc");
    assert.equal(await expressions.first().inputValue(), "(H01M10/613)");
    assert.equal(await expressions.nth(1).inputValue(), '("流量控制")');
    await modes.first().selectOption("keywords");
    assert.match(await expressions.first().inputValue(), /转速/);

    let requests = 0;
    await page.route("**/api/report/keyword-expansions", route => {
      requests++;
      return route.fulfill({ json: { candidates: [
        { term: "差温调速", relation: "SYNONYM" }, { term: "温度控制", relation: "BROADER" },
        { term: "转速", relation: "COORDINATE" },
      ] } });
    });
    await button("温差调速").first().click();
    const candidate = button("差温调速");
    assert.equal(await candidate.getAttribute("aria-pressed"), "false");
    await candidate.click();
    assert.equal(await candidate.getAttribute("aria-pressed"), "true");
    assert.match(await expressions.first().inputValue(), /"温差调速" OR "差温调速"/);
    await button("温差调速 OR 差温调速").click();
    await button("温差调速 OR 差温调速").click();
    await candidate.click();
    assert.equal(await candidate.getAttribute("aria-pressed"), "false");
    assert.equal(requests, 1);
    assert.equal(await expressions.first().inputValue(), '("温差调速" AND "转速")');
    await button("温差调速").first().click();
    await addIpc.click();
    const code = page.getByRole("textbox", { name: /新 IPC 分类号/ });
    await code.fill("错误分类号");
    await code.press("Enter");
    await feature.getByRole("alert").getByText("请检查 IPC 分类号格式").waitFor();
    await code.fill("h01m 10/613");
    await code.press("Enter");
    await feature.getByRole("alert").getByText("IPC 分类号已存在").waitFor();
    await code.fill("b60l 58/26");
    await code.press("Enter");
    assert.equal(await modes.first().inputValue(), "keywords_ipc");
    assert.match(await expressions.first().inputValue(), /H01M10\/613 OR B60L58\/26/);
    assert.equal(await expressions.nth(1).inputValue(), '("流量控制")');
    await button("B60L58/26 中文含义").hover();
    await page.getByRole("tooltip").getByText(/暂不支持根据已有分类号/).waitFor();
    await page.keyboard.press("Escape");
  });

  await t.test("用户消息靠右，助手正文通栏，保留 Markdown 排版", async () => {
    await page.goto("/qa?conversationId=demo-chat");
    const user = page.locator(".studio-message-user .studio-message-copy");
    const answer = page.locator(".studio-message-assistant [data-answer-body]");
    await answer.getByText("进出口温差", { exact: true }).waitFor();
    assert.equal(await answer.locator("strong").count(), 2);
    assert.ok((await user.boundingBox()).x > (await answer.boundingBox()).x);
  });
  assert.deepEqual(errors, []);
});
