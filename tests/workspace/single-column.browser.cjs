const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 使用虚构的会话和报告，仅检查页面行为，不上传文件或启动真实检索。
test("单栏检索工作区与问答历史", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", reducedMotion: "reduce" });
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
  // 校验提示通过 ToastSlot 渲染在全局通知区。
  const validationError = text => page.locator('[data-slot="alert"][role="alert"]').filter({ hasText: text });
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
    await validationError("申请日起始日期不能晚于结束日期").waitFor();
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

  await t.test("按特征编辑关键词和 IPC，原文、推荐与暂存条件相互独立", async () => {
    const ipcQueries = [];
    const delayed = Promise.withResolvers();
    const started = Promise.withResolvers();
    await page.route("**/api/report/ipc-recommendations", route => {
      const body = route.request().postDataJSON();
      ipcQueries.push(body);
      const word = body.keywords[0];
      if (word === "待取消") {
        started.resolve();
        return delayed.promise.then(() => route.fulfill({ json: { items: [{ code: "B01D" }] } }));
      }
      const codes = word === "测温" ? ["G01K", "G01D"] : word === "差温调速" ? ["G05D", "H02K"] : ["H02K", "G01D"];
      return route.fulfill({ json: { items: codes.map(code => ({ code, description: code })), unverified: false } });
    });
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
    const list = page.getByRole("group", { name: "候选检索式" });
    const feature = page.getByRole("dialog", { name: "编辑检索条件" });
    const switchPage = name => feature.getByRole("tab", { name, exact: true }).click();
    await list.waitFor();
    const add = button("添加关键词").first();
    const addIpc = button("添加 IPC").first();
    const topic = page.getByLabel("检索主题", { exact: true });
    assert.equal(await add.count(), 0);
    assert.equal(await addIpc.count(), 0);
    for (const width of [320, 360, 375, 640, 768, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await topic.inputValue(), state.strategy.topic);
      assert.ok(await topic.evaluate(el => el.scrollWidth <= el.clientWidth), `检索主题横向溢出 ${width}`);
      assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth), `特征卡横向溢出 ${width}`);
    }
    const source = list.getByRole("button", { name: "F0 查看方案原文" });
    await source.click();
    const original = page.getByRole("dialog", { name: "F0 方案原文" });
    await original.getByText(raw, { exact: true }).waitFor();
    await original.getByRole("button", { name: "关闭方案原文" }).click();
    await original.waitFor({ state: "detached" });
    await button("编辑检索条件").click();
    assert.equal(await feature.getByText("查看方案原文").count(), 0);
    await add.click();
    await page.getByPlaceholder("输入关键词，多个词用逗号分隔").fill("转速");
    assert.equal(await page.getByRole("group", { name: "文本编辑工具" }).count(), 0);
    const nextRecommendation = () => page.waitForResponse(response =>
      response.url().endsWith("/api/report/ipc-recommendations") && response.request().method() === "POST");
    await Promise.all([nextRecommendation(), button("确认添加").click()]);
    await switchPage("IPC 分类号");
    const option = code => feature.getByRole("checkbox", { name: "F0 限定 IPC " + code, exact: true });
    const recommended = option("H02K");
    await recommended.waitFor();
    assert.deepEqual(ipcQueries, [{ keywords: ["转速"], featureText: "温差调速", candidatesOnly: true }]);
    assert.equal(await recommended.isChecked(), false);
    const scope = feature.getByRole("checkbox", { name: /限定 IPC H01M10\/613/ });
    const types = feature.getByRole("group", { name: "检索式类型" });
    const type = name => types.getByRole("checkbox", { name, exact: true });
    const selectCombinedOnly = async () => {
      await type("关键词 + IPC").check();
      await type("仅关键词").uncheck();
      await type("仅 IPC").uncheck();
      assert.equal(await expressions.count(), 1);
    };
    const expressions = page.locator('textarea[aria-label$=" 检索式"]');
    await scope.check();
    assert.ok(await type("仅关键词").isChecked());
    assert.doesNotMatch(await expressions.first().inputValue(), /H01M/);
    await selectCombinedOnly();
    assert.match(await expressions.first().inputValue(), /转速.*H01M/);
    const checkOther = async () => {
      const previous = await expressions.first().inputValue();
      await feature.getByRole("combobox").selectOption("routeF1");
      assert.equal(await expressions.first().inputValue(), '("流量控制")');
      await feature.getByRole("combobox").selectOption("routeF0");
      assert.equal(await expressions.first().inputValue(), previous);
    };
    await scope.uncheck();
    assert.doesNotMatch(await expressions.first().inputValue(), /H01M/);
    await checkOther();
    await switchPage("关键词");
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
    const candidate = feature.getByLabel("关键词拓展", { exact: true }).getByRole("button", { name: "差温调速" });
    assert.equal(await candidate.getAttribute("aria-pressed"), "false");
    await Promise.all([nextRecommendation(), candidate.click()]);
    assert.equal(await candidate.getAttribute("aria-pressed"), "true");
    assert.match(await expressions.first().inputValue(), /"温差调速" OR "差温调速"/);
    const expandedGroup = feature.getByRole("group", { name: "温差调速 OR 差温调速", exact: true });
    await expandedGroup.getByText("OR", { exact: true }).waitFor();
    const background = el => getComputedStyle(el).backgroundColor;
    const tagColor = await expandedGroup.evaluate(background);
    assert.notEqual(tagColor, "rgba(0, 0, 0, 0)", "OR 和两侧的词共用有底色的标签");
    assert.equal(tagColor, await feature.getByRole("group", { name: "转速", exact: true }).evaluate(background));
    assert.equal(await expandedGroup.locator("svg.lucide-chevron-down").count(), 0);
    await switchPage("IPC 分类号");
    await option("G05D").waitFor();
    assert.equal(await recommended.count(), 1, "两个词推荐同一分类号只展示一次");
    assert.equal(await feature.getByRole("region", { name: "根据新增关键词推荐 IPC" }).count(), 0);
    assert.equal(await feature.getByLabel("F0 IPC 中文释义").getByRole("checkbox").count(), 4);
    assert.deepEqual(ipcQueries.map(input => input.keywords[0]), ["转速", "差温调速"]);
    await switchPage("关键词");
    await button("温差调速").click();
    await button("温差调速").click();
    await candidate.click();
    assert.equal(await candidate.getAttribute("aria-pressed"), "false");
    assert.equal(await expandedGroup.count(), 0);
    assert.equal(requests, 1);
    assert.equal(await expressions.first().inputValue(), '("温差调速" AND "转速")');
    await button("温差调速").first().click();
    await switchPage("IPC 分类号");
    assert.equal(await option("G05D").count(), 0);
    assert.equal(await recommended.count(), 1);
    await scope.check();
    await selectCombinedOnly();
    await addIpc.click();
    const code = page.getByRole("textbox", { name: /新 IPC 分类号/ });
    await code.fill("错误分类号");
    assert.equal(await page.getByRole("group", { name: "文本编辑工具" }).count(), 0);
    await code.press("Enter");
    const inputError = page.getByRole("dialog", { name: /添加 IPC/ }).getByRole("alert");
    await inputError.filter({ hasText: "请检查 IPC 分类号格式" }).waitFor();
    await code.fill("h01m 10/613");
    await code.press("Enter");
    await inputError.filter({ hasText: "IPC 分类号已存在" }).waitFor();
    await code.fill("b60l 58/26");
    await code.press("Enter");
    assert.ok(await scope.isChecked());
    assert.match(await expressions.first().inputValue(), /H01M10\/613 OR B60L58\/26/);
    await checkOther();
    await button("B60L58/26 中文含义").hover();
    await page.getByRole("tooltip").getByText(/暂不支持根据已有分类号/).waitFor();
    await feature.getByRole("tab", { name: "IPC 分类号" }).hover();
    await page.getByRole("tooltip").waitFor({ state: "hidden" });
    const position = await recommended.boundingBox();
    await recommended.check();
    assert.deepEqual(await recommended.boundingBox(), position);
    assert.match(await expressions.first().inputValue(), /H01M10\/613 OR B60L58\/26 OR H02K/);
    await recommended.uncheck();
    assert.doesNotMatch(await expressions.first().inputValue(), /H02K/);
    const action = name => feature.getByRole("button", { name, exact: true });
    const remove = async (...labels) => {
      await action("移除").click();
      assert.ok(await action("移除所选").isDisabled());
      for (const label of labels) await action(label).click();
      await action(`移除所选（${labels.length}）`).click();
    };
    assert.equal(await feature.getByRole("button", { name: /^删除(关键词|IPC)/ }).count(), 0);
    const beforeRemoval = await expressions.first().inputValue();
    await action("移除").click();
    await action("IPC 分类号 H01M10/613").click();
    await action("IPC 分类号 B60L58/26").click();
    assert.ok(await action("移除所选（2）").isEnabled());
    assert.equal(await expressions.first().inputValue(), beforeRemoval);
    await action("IPC 分类号 H01M10/613").click();
    assert.equal(await action("IPC 分类号 H01M10/613").getAttribute("aria-pressed"), "false");
    await action("取消移除").click();
    assert.equal(await expressions.first().inputValue(), beforeRemoval);
    await remove("IPC 分类号 B60L58/26");
    assert.doesNotMatch(await expressions.first().inputValue(), /B60L/);
    const reset = feature.getByRole("button", { name: "重置", exact: true });
    assert.ok(await reset.isEnabled());
    await reset.click();
    assert.equal(await expressions.first().inputValue(), '("温差调速")');
    assert.ok(await scope.isChecked(), "重置恢复原始特征中的 IPC");
    assert.deepEqual(await expressions.allTextContents(), ['("温差调速")', '("温差调速") AND (H01M10/613)', '(H01M10/613)']);
    assert.equal(await recommended.count(), 0);
    await switchPage("关键词");
    const popover = page.getByRole("dialog", { name: /添加关键词/ });
    await add.click();
    await popover.getByRole("textbox").fill("待取消");
    await page.keyboard.press("Escape");
    await popover.waitFor({ state: "hidden" });
    await add.click();
    assert.equal(await popover.getByRole("textbox").inputValue(), "");
    await popover.getByRole("textbox").fill("转速，测温，转速");
    await popover.getByRole("button", { name: "确认添加" }).click();
    await switchPage("IPC 分类号");
    await recommended.waitFor();
    await option("G01K").waitFor();
    assert.deepEqual(ipcQueries.slice(-2).map(input => input.keywords).sort(), [["测温"], ["转速"]].sort());
    assert.ok(ipcQueries.every(input => input.keywords.length === 1 && input.keywords[0] !== "温差调速"));
    assert.equal(await option("G01D").count(), 1);
    await option("G01D").check();
    await selectCombinedOnly();
    assert.ok(await option("G01D").isChecked());
    assert.equal((await expressions.first().inputValue()).match(/G01D/g).length, 1);
    await option("G01D").uncheck();
    assert.doesNotMatch(await expressions.first().inputValue(), /G01D/);

    await switchPage("关键词");
    await remove("关键词 转速");
    await switchPage("IPC 分类号");
    assert.equal(await recommended.count(), 0);
    assert.equal(await option("G01D").count(), 1);
    await option("G01K").check();
    await selectCombinedOnly();
    await switchPage("关键词");
    await add.click();
    await popover.getByRole("textbox").fill("待取消");
    await popover.getByRole("textbox").press("Enter");
    await switchPage("IPC 分类号");
    await started.promise;
    await switchPage("关键词");
    await remove("关键词 待取消");
    delayed.resolve();
    assert.equal(ipcQueries.filter(q => q.keywords[0] === "待取消").length, 1);
    await action("移除").click();
    await action("关键词 测温").press("Space");
    await page.keyboard.press("Escape");
    await action("移除").waitFor();
    assert.match(await expressions.first().inputValue(), /测温/);
    await remove("关键词 温差调速");
    await switchPage("IPC 分类号");
    assert.equal(await option("B01D").count(), 0, "过期推荐不会回填");
    await remove("IPC 分类号 H01M10/613");
    assert.equal(await expressions.first().inputValue(), '("测温") AND (G01K)');
    assert.equal(requests, 1, "选择要移除的关键词时不应触发语义扩展");
    await reset.click();
    assert.equal(await expressions.first().inputValue(), '("温差调速")');
    assert.equal(await feature.getByRole("button", { name: "H01M10/613 中文含义" }).count(), 1);
    assert.equal(await feature.getByRole("region", { name: "根据新增关键词推荐 IPC" }).count(), 0);
    assert.equal(await option("B01D").count(), 0);
    await checkOther();
    await switchPage("关键词");

    await page.setViewportSize({ width: 320, height: 850 });
    const longWord = "精密定位".repeat(24);
    await add.click();
    await popover.getByRole("textbox").fill(longWord);
    await popover.getByRole("textbox").press("Enter");
    await action(longWord).waitFor();
    assert.ok(await feature.evaluate(el => el.scrollWidth <= el.clientWidth), "窄屏长关键词换行");
    await action("移除").click();
    await action("关键词 " + longWord).click();
    assert.ok(await feature.evaluate(el => el.scrollWidth <= el.clientWidth), "窄屏多选移除保持在卡片内");
    await action("移除所选（1）").click();
    assert.equal(await expressions.first().inputValue(), '("温差调速")');
    await action("应用修改").click();
    await page.setViewportSize({ width: 1440, height: 920 });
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
