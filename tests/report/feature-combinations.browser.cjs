const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

function strategyTask(conversationId) {
  const sourceIds = ["p1"];
  const text = "移动机器人采用激光雷达和惯性测量单元进行融合定位。";
  const terms = [["移动机器人"], ["激光雷达", "LiDAR"], ["惯性测量单元", "IMU"], ["融合定位"]];
  const features = terms.map(([term], index) => ({
    id: `F${index + 1}`, text: term, importance: "CORE", isInnovation: true, synonyms: [],
  }));
  const targetStructure = {
    sourceIds, sourceBlocks: [{ id: "p1", text, locator: "技术方案" }],
    schemeGroups: [], memberships: [], alternatives: [], targets: [],
    features: features.map(({ id, text }) => ({
      id, text, sourceIds, type: "CORE", hierarchyLevel: "L1", attributionStatus: "UNRESOLVED",
      citations: [{ sourceId: "p1", quote: text }], sourceStatus: "LOCATED", reviewStatus: "CONFIRMED",
    })),
    relations: [{
      id: "R1", fromId: "F2", toId: "F3", sourceIds, logic: "AND", sourceStatus: "LOCATED",
      description: "同时使用两种传感器", citations: [{ sourceId: "p1", quote: "激光雷达和惯性测量单元" }],
    }],
  };
  const routes = features.map(({ id, text }, index) => ({
    id: "route-" + id, featureId: id, label: text, purpose: "SEMANTIC",
    keywords: terms[index], keywordMatch: "all", keywordStatus: "ready",
    keywordGroups: [{ keywords: terms[index], operator: terms[index].length > 1 ? "OR" : "AND" }],
    // F2 和 F3 均有 IPC，兼容旧草稿尚未设置多选类型的情况。
    searchMode: id === "F2" ? "keywords_ipc" : "keywords",
    ipcCodes: id === "F2" ? ["G01S17/00", "G01S17/89"] : id === "F3" ? ["G01C"] : [],
  }));
  const state = {
    disclosure: { technicalSolution: text, sourceBlocks: targetStructure.sourceBlocks },
    strategy: { topic: "移动机器人融合定位", keywords: ["移动机器人"], ipcCodes: [] },
    retrievalPlan: { mode: "feature-semantic", preparationStage: "queries", queryScope: "L1", features, routes, targetStructure },
  };
  return {
    id: "demo-task", conversationId, workflowRunId: "demo-run", currentStage: "strategy",
    status: "awaiting_approval", state, pendingApproval: { kind: "strategy", data: state },
  };
}

async function openReport(t, report) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000", reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  const errors = [], submissions = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const respond = json => route.fulfill({ json });
    if (pathname === "/api/agent/conversations")
      return respond({ items: [{ id: report.conversationId, type: "report", title: report.state.strategy.topic, updatedAt: "2026-12-13" }] });
    if (pathname === "/api/agent/disclosures") return respond({ items: [] });
    if (pathname === "/api/report/ipc-meanings") return respond({ descriptions: {}, ancestors: {} });
    if (pathname === "/api/report/ipc-recommendations") return respond({ items: [] });
    if (pathname === "/api/agent/reports/workspace") return respond({ revision: request.postDataJSON().revision + 1 });
    if (pathname === "/api/agent/reports" && request.method() === "GET" && searchParams.get("conversationId") === report.conversationId)
      return respond({ report });
    if (request.method() === "POST") submissions.push(pathname);
    return route.fulfill({ status: 404, json: { error: "未预期的请求" } });
  });
  await page.goto("/report?conversationId=" + report.conversationId);
  const button = name => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "选择检索式" });
  return { page, button, dialog, submissions, errors };
}

async function selectSensorPair(dialog) {
  const boxes = dialog.getByRole("group", { name: "候选检索式" }).getByRole("checkbox");
  await boxes.first().uncheck();
  await boxes.last().uncheck();
  await dialog.getByRole("combobox", { name: "连接方式" }).selectOption("AND");
}

test("改词即推荐，反复打开 IPC、切换特征和重新编辑均复用结果", async t => {
  const report = strategyTask("demo-ipc-rename");
  const first = report.state.retrievalPlan.routes[0];
  first.keywords = ["E"];
  first.keywordGroups = [{ keywords: ["E"], operator: "AND" }];
  first.ipcCodes = ["G05D"];
  const { page, button, errors } = await openReport(t, report);
  const calls = [], meanings = [];
  const release = Promise.withResolvers();
  await page.route("**/api/report/ipc-meanings", route => {
    meanings.push(route.request().postDataJSON().codes);
    return route.fulfill({ json: { descriptions: {}, ancestors: {} } });
  });
  await page.route("**/api/report/ipc-recommendations", async route => {
    const input = route.request().postDataJSON();
    calls.push(input);
    if (input.keywords[0] === "序列词") {
      await release.promise;
      return route.fulfill({ json: { items: [{ code: "G05D" }, { code: "G06F" }, { code: "g06f" }] } });
    }
    if (calls.length === 2) return route.fulfill({ status: 503, json: { error: "稍后重试" } });
    return route.fulfill({ json: { items: [] } });
  });
  const card = page.getByRole("dialog", { name: "编辑检索条件" });
  const switchTab = name => card.getByRole("tab", { name, exact: true }).click();
  const ipc = () => switchTab("IPC 分类号");
  const rename = async (old, word) => {
    await button("修改关键词 " + old).click();
    await page.getByRole("textbox", { name: "L1-01 新关键词" }).fill(word);
    const [request] = await Promise.all([page.waitForRequest("**/api/report/ipc-recommendations"), button("确认修改").click()]);
    return request.postDataJSON();
  };
  await button("编辑检索条件").click();
  assert.deepEqual(await rename("E", "序列词"), { keywords: ["序列词"], featureText: "移动机器人", candidatesOnly: true });
  await ipc();
  await switchTab("关键词");
  await card.getByRole("combobox").selectOption("route-F2");
  await page.waitForTimeout(350);
  release.resolve();
  await card.getByRole("combobox").selectOption("route-F1");
  await ipc();
  const option = card.getByRole("checkbox", { name: "L1-01 限定 IPC G06F" });
  await option.waitFor();
  assert.equal(await option.isChecked(), false);
  assert.equal(await card.getByRole("checkbox", { name: /限定 IPC/ }).count(), 2);
  assert.equal(await card.getByRole("group", { name: "序列词 推荐 IPC" }).count(), 0);
  assert.doesNotMatch(await card.getByRole("textbox", { name: "L1-01 检索式" }).inputValue(), /G06F/);
  if (process.env.CONDITION_SCREENSHOTS) await card.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/merged.png" });
  await page.waitForTimeout(350);
  const lookups = meanings.length;
  for (const pageName of ["关键词", "检索字段", "关键词"]) {
    await switchTab(pageName);
    await ipc();
    assert.equal(await option.count(), 1);
  }
  await page.waitForTimeout(800);
  assert.equal(meanings.length, lookups);
  assert.equal(calls.length, 1);
  await button("应用修改").click();
  await button("编辑检索条件").click();
  await ipc();
  await option.waitFor();
  await page.waitForTimeout(350);
  assert.equal(calls.length, 1);
  await switchTab("关键词");
  await rename("序列词", "新序列");
  await ipc();
  await button("重试推荐").waitFor();
  assert.equal(await option.count(), 0);
  await switchTab("关键词");
  await ipc();
  await page.waitForTimeout(350);
  assert.equal(calls.length, 2);
  await Promise.all([page.waitForResponse("**/api/report/ipc-recommendations"), button("重试推荐").click()]);
  await switchTab("关键词");
  await ipc();
  await page.waitForTimeout(350);
  assert.equal(calls.length, 3, "空结果也应复用");
  assert.deepEqual(errors, []);
});

test("方案原文在独立弹窗中完整展示，长文可滚动，关闭后保留候选位置和勾选状态", async t => {
  const report = strategyTask("demo-source");
  const raw = "方案开头\n" + "背景资料。\n".repeat(60) + report.state.disclosure.technicalSolution +
    "\n\n" + "附图说明。\n".repeat(60) + "方案末尾";
  report.state.disclosure.sourceBlocks[0].text = raw;
  const { page, button, errors } = await openReport(t, report);
  const list = page.getByRole("group", { name: "候选检索式" });
  await list.getByRole("checkbox", { name: /L1-02/ }).uncheck();
  for (const [width, height, label, quote] of [
    [1280, 800, "L1-01", "移动机器人"], [320, 568, "L1-02", "激光雷达"],
  ]) {
    await page.setViewportSize({ width, height });
    const trigger = button(label + " 查看方案原文");
    await trigger.scrollIntoViewIfNeeded();
    const before = await trigger.boundingBox();
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: label + " 方案原文" });
    const body = dialog.getByRole("region", { name: label + " 方案原文" });
    assert.equal(await body.textContent(), raw);
    assert.equal(await body.locator("mark").textContent(), quote);
    assert.ok(await body.evaluate(el => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth));
    await dialog.getByRole("button", { name: "关闭方案原文" }).hover();
    const box = await dialog.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height);
    assert.equal(await body.evaluate(el => !!el.closest('[aria-label="候选检索式"]')), false);
    if (process.env.CONDITION_SCREENSHOTS)
      await dialog.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/source-" + width + ".png" });
    await body.hover();
    const panel = await body.elementHandle();
    await page.mouse.wheel(0, -5000);
    await page.waitForFunction(el => el.scrollTop === 0, panel);
    await page.mouse.wheel(0, 5000);
    await page.waitForFunction(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1, panel);
    await body.press("Home");
    await page.waitForFunction(el => el.scrollTop === 0, panel);
    await body.press("End");
    await page.waitForFunction(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1, panel);
    if (width === 320) await button("关闭方案原文").click();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await trigger.waitFor();
    assert.deepEqual(await trigger.boundingBox(), before);
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
    assert.deepEqual(await list.getByRole("checkbox").evaluateAll(items => items.map(item => item.checked)), [true, false, true, true]);
  }
  assert.deepEqual(errors, []);
});

test("编辑时分类号不换位，长字段表可上下滚动", async t => {
  const report = strategyTask("demo-conditions");
  const route = report.state.retrievalPlan.routes[0];
  route.keywords = ["移动机器人", "自主导航", "移动平台", "环境感知", "路径规划", "传感器融合", "地图构建", "惯性测量单元"];
  route.keywordGroups = [{ keywords: route.keywords, operator: "OR" }];
  route.ipcCodes = ["G01S17/00", "G01S17/89", "G01C", "G05D", "B25J", "G06T", "G06F", "H04N"];
  route.initialRecommendation = { items: [{ code: "G01S17/00", description: "激光测距", evidence: { score: 1 } }] };
  const { page, button, errors } = await openReport(t, report);
  await button("编辑检索条件").click();
  const dialog = page.getByRole("dialog", { name: "编辑检索条件" });
  const tab = name => dialog.getByRole("tab", { name, exact: true }).click();
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await tab("IPC 分类号");
  await page.waitForTimeout(250);
  const codes = dialog.getByRole("checkbox", { name: /限定 IPC/ });
  const order = () => codes.evaluateAll(items => items.map(item => item.getAttribute("aria-label")));
  const initial = await order();
  assert.equal(initial.length, 8);
  assert.doesNotMatch(await dialog.innerText(), /查看方案原文|推荐依据与试检索/);
  const last = codes.last();
  const before = await last.boundingBox();
  await last.check();
  await settle();
  assert.deepEqual(await order(), initial);
  assert.deepEqual(await last.boundingBox(), before);
  const select = dialog.getByRole("combobox", { name: "技术特征" });
  await select.selectOption("route-F2");
  await select.selectOption("route-F1");
  assert.deepEqual(await order(), initial);
  assert.ok(await last.isChecked());
  await last.uncheck();
  assert.deepEqual(await order(), initial);
  await page.setViewportSize({ width: 320, height: 568 });
  await last.scrollIntoViewIfNeeded();
  await settle();
  const narrow = await last.boundingBox();
  await last.check();
  await settle();
  assert.deepEqual(await last.boundingBox(), narrow);
  assert.deepEqual(await order(), initial);
  if (process.env.CONDITION_SCREENSHOTS)
    await dialog.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/ipc.png" });
  await last.uncheck();
  await tab("检索字段");
  const table = dialog.getByRole("region", { name: "关键词检索字段" });
  const field = dialog.getByRole("checkbox", { name: "惯性测量单元 摘要", exact: true });
  const apply = dialog.getByRole("button", { name: "应用修改" });
  for (const [width, height] of [[1440, 900], [1024, 640], [375, 680], [320, 568], [844, 390], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await settle();
    const box = await dialog.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height);
    if (width > 1000) assert.ok(box.width > 850);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1), "弹窗溢出 " + width);
    const space = await table.boundingBox();
    assert.ok(space.height > 90, "字段区可用高度 " + width + " " + space.height);
    const footer = await apply.boundingBox();
    await table.hover();
    await page.mouse.wheel(0, 1800);
    await page.waitForFunction(() => {
      const el = document.querySelector('[aria-label="关键词检索字段"]');
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    assert.deepEqual(await apply.boundingBox(), footer);
    await field.uncheck();
    await field.check();
    assert.ok(await field.isChecked());
    const row = await field.boundingBox();
    assert.ok(row.y > space.y && row.y + row.height <= space.y + space.height);
    await table.hover();
    await page.mouse.wheel(0, -1800);
    await page.waitForFunction(() => document.querySelector('[aria-label="关键词检索字段"]').scrollTop === 0);
    if (process.env.CONDITION_SCREENSHOTS)
      await page.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/fields-" + width + ".png" });
  }
  await apply.click();
  await dialog.waitFor({ state: "hidden" });
  await button("生成检索式").click();
  assert.match(await page.locator("#manual-query").inputValue(), /AB="惯性测量单元"/);
  assert.deepEqual(errors, []);
});

test("在生成页直接选择特征，关键词简式不显示 IPC，跳转后向量输入与检索式范围一致", async t => {
  const { page, button, submissions, errors } = await openReport(t, strategyTask("demo-combinations"));
  const list = page.getByRole("group", { name: "候选检索式" });
  const boxes = list.getByRole("checkbox");
  await boxes.first().waitFor();
  assert.deepEqual(await boxes.evaluateAll(items => items.map(item => item.checked)), [true, true, true, true]);
  assert.doesNotMatch(await list.innerText(), /G01S|G01C|推荐组合/);
  assert.equal(await button("编辑检索条件").count(), 1);
  await button("取消全选").click();
  assert.ok(await button("生成检索式").isDisabled());
  await button("全选").click();
  await selectSensorPair(page);
  await button("生成检索式").click();
  const vector = page.getByRole("group", { name: "语义检索输入" });
  assert.deepEqual(await vector.getByRole("textbox").evaluateAll(fields => fields.map(field => field.value)), ["激光雷达", "惯性测量单元"]);
  assert.match(await vector.innerText(), /L1-02[\s\S]*AND[\s\S]*L1-03/);
  assert.doesNotMatch(await vector.innerText(), /移动机器人|融合定位|G01C/);
  assert.match(await page.locator("#manual-query").inputValue(), /激光雷达.*LiDAR.* OR .*G01S17\/00 OR G01S17\/89.* AND .*惯性测量单元.*IMU.* OR .*G01C/);
  assert.ok(await button("检索专利").isEnabled());
  assert.deepEqual(submissions, []);
  assert.deepEqual(errors, []);
});

test("编辑、取消与应用按特征隔离，OR 的向量范围与提交检索式一致", async t => {
  const { page, button, errors } = await openReport(t, strategyTask("demo-isolated"));
  const card = page.getByRole("dialog", { name: "编辑检索条件" });
  const terms = page.getByRole("group", { name: "候选检索式" });
  await selectSensorPair(page);
  await page.getByRole("combobox", { name: "连接方式" }).selectOption("OR");
  await button("编辑检索条件").click();
  await button("修改关键词 LiDAR").click();
  await page.getByRole("textbox", { name: "L1-02 新关键词" }).fill("激光测距雷达");
  await button("确认修改").click();
  await card.getByRole("tab", { name: "IPC 分类号" }).click();
  await button("修改 IPC G01S17/89").click();
  await page.getByRole("textbox", { name: "L1-02 新 IPC 分类号" }).fill("G01S17/90");
  await button("确认修改").click();
  await card.getByRole("combobox").selectOption("route-F3");
  await card.getByRole("checkbox", { name: /限定 IPC G01C/ }).check();
  await button("应用修改").click();
  assert.match(await terms.innerText(), /激光测距雷达/);
  assert.doesNotMatch(await terms.innerText(), /G01S|G01C/);
  await button("生成检索式").click();
  const vector = page.getByRole("group", { name: "语义检索输入" });
  assert.match(await vector.innerText(), /L1-02[\s\S]*OR[\s\S]*L1-03/);
  assert.deepEqual(await vector.getByRole("textbox").evaluateAll(fields => fields.map(field => field.value)), ["激光雷达", "惯性测量单元"]);
  let submitted;
  await page.route("**/api/agent/reports", route => {
    submitted = route.request().postDataJSON().manualSearch;
    return route.fulfill({ status: 422, json: { error: "已截获检索请求" } });
  });
  await Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  assert.equal(submitted.formulaLabels.connector, "OR");
  assert.deepEqual(submitted.formulaLabels.features.map(f => f.featureId), ["F2", "F3"]);
  assert.match(submitted.formulaLabels.features[0].formula, /激光测距雷达.*G01S17\/90/);
  assert.doesNotMatch(submitted.formulaLabels.features[0].formula, /G01C/);
  assert.deepEqual(submitted.formulaLabels.features[1].formulaSet.ipcCodes, ["G01C"]);
  assert.match(submitted.formula, /G01C/);
  assert.equal(submitted.exploration.semanticText, ["激光雷达", "惯性测量单元"].join("\n"));
  assert.deepEqual(errors, []);
});

test("组合时自动化简，手动输入时保留草稿并按预览提交", async t => {
  const report = strategyTask("demo-simplify");
  const routes = report.state.retrievalPlan.routes;
  for (const [i, code] of [[1, "CL"], [2, "DESC"]]) {
    routes[i] = { ...routes[i], keywords: ["装置", "控制"], keywordGroups: [], ipcCodes: [],
      searchMode: "keywords", formulaMode: "manual", formula: 'TI="装置" AND ' + code + '="控制"' };
  }
  const { page, button, submissions, errors } = await openReport(t, report);
  await selectSensorPair(page);
  await page.getByRole("combobox", { name: "连接方式" }).selectOption("OR");
  const simplified = 'TI="装置" AND (CL="控制" OR DESC="控制")';
  await button("生成检索式").click();
  await page.getByRole("group", { name: "语义检索输入" }).getByText("OR", { exact: true }).waitFor();
  const input = page.locator("#manual-query");
  assert.equal(await input.inputValue(), simplified);
  const draft = "(A AND B) OR (A AND C)";
  await input.fill(draft);
  await page.getByText("A AND (B OR C)", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(submissions, []);
  let submitted;
  await page.route("**/api/agent/reports", route => {
    submitted = route.request().postDataJSON().manualSearch;
    return route.fulfill({ status: 422, json: { error: "已截获检索请求" } });
  });
  await Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  assert.equal(submitted.formula, "A AND (B OR C)");
  assert.equal(submitted.exploration.mode, "hybrid");
  assert.equal(submitted.exploration.semanticText, "激光雷达\n惯性测量单元");
  assert.equal(submitted.exploration.retainFeatures, true);
  assert.equal(submitted.formulaLabels.formula, simplified);
  assert.equal(submitted.exploration.solutionText, undefined);
  assert.equal(submitted.exploration.includeSolution, undefined);
  await button("解除特征关联").click();
  await Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  assert.equal(submitted.exploration.semanticText, "A B C");
  assert.equal(submitted.formulaLabels, undefined);
  assert.equal(submitted.exploration.solutionText, undefined);
  assert.deepEqual(errors, []);
});

test("每个关键词可单独设置字段，取消、批量、切换 IPC、组合与再次编辑均保留作用范围", async t => {
  const { page, button, submissions, errors } = await openReport(t, strategyTask("demo-keyword-fields"));
  const card = page.getByRole("dialog", { name: "编辑检索条件" });
  const selectTab = name => card.getByRole("tab", { name, exact: true }).click();
  const choose = async () => {
    await button("编辑检索条件").click();
    await card.getByRole("combobox", { name: "技术特征" }).selectOption("route-F2");
  };
  const formula = card.getByRole("textbox", { name: "L1-02 关键词 + IPC 检索式" });
  let fields = card;
  const box = name => fields.getByRole("checkbox", { name, exact: true });
  const action = name => fields.getByRole("button", { name, exact: true }).click();
  await choose();
  const original = await formula.inputValue();
  await selectTab("检索字段");
  assert.equal(await box("全部关键词 全文").isChecked(), true);
  await box("全部关键词 摘要").check();
  assert.ok(await box("LiDAR 摘要").isChecked());
  assert.match(await formula.inputValue(), /AB=/);
  await action("取消");
  await page.setViewportSize({ width: 375, height: 730 });
  await choose();
  assert.equal(await formula.inputValue(), original);
  await selectTab("检索字段");
  assert.equal(await box("LiDAR 摘要").isChecked(), false);
  await box("激光雷达 标题").check();
  await box("激光雷达 摘要").check();
  await box("LiDAR 权利要求书").check();
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
  const expected = '((TIAB="激光雷达" OR CL="LiDAR")) AND (G01S17/00 OR G01S17/89)';
  assert.equal(await formula.inputValue(), expected);
  await selectTab("IPC 分类号");
  const ipc = box("L1-02 限定 IPC G01S17/89");
  await ipc.uncheck();
  assert.doesNotMatch(await formula.inputValue(), /G01S17\/89/);
  await ipc.check();
  assert.equal(await formula.inputValue(), expected);
  await card.getByRole("combobox").selectOption("route-F3");
  assert.doesNotMatch(await card.getByLabel("L1-03 检索式", {exact:true}).inputValue(), /LiDAR|G01S|CL=/);
  await card.getByRole("combobox").selectOption("route-F2");
  assert.equal(await formula.inputValue(), expected);
  await action("应用修改");
  await page.setViewportSize({ width: 1280, height: 800 });
  await selectSensorPair(page);
  await button("生成检索式").click();
  const query = page.locator("#manual-query");
  assert.match(await query.inputValue(), /TIAB="激光雷达" OR CL="LiDAR"/);
  assert.equal(await button("编辑检索条件").count(), 0);
  fields = page.getByRole("dialog", { name: "选择检索字段" });
  await button("检索字段").click();
  assert.equal(await box("LiDAR 权利要求书").isChecked(), true);
  await box("LiDAR 说明书").check();
  await action("确认");
  const revised = await query.inputValue();
  assert.ok(revised.includes('DESC="LiDAR"'));
  assert.ok(revised.includes('TIAB="激光雷达"'));
  assert.ok(revised.includes("G01S17/00 OR G01S17/89"));
  await button("检索字段").click();
  await box("全部关键词 全文").check();
  await action("确认");
  assert.doesNotMatch(await query.inputValue(), /TIAB=|CL=|DESC=/);
  fields = card;
  await page.getByRole("tab", { name: "生成检索式", exact: true }).click();
  await choose();
  assert.equal(await formula.inputValue(), expected, "检索页修改不会覆盖生成页的条件");
  await action("取消");
  await page.getByRole("tab", { name: "专利检索", exact: true }).click();
  fields = page.getByRole("dialog", { name: "选择检索字段" });
  await page.setViewportSize({ width: 375, height: 720 });
  await query.fill(Array.from({ length: 20 }, (_, i) => '"' + (i === 2 ? "A".repeat(100) : "词" + (i + 1)) + '"').join(" AND "));
  await button("检索字段").click();
  await box("词20 标题").check();
  assert.ok(await fields.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1));
  await action("确认");
  assert.ok((await query.inputValue()).endsWith('TI="词20"'));
  assert.deepEqual(submissions, []);
  assert.deepEqual(errors, []);
});

test("只有一项特征时按概念交叉检索，切换连接方式仍保留同义词和整式的 IPC 范围", async t => {
  const report = strategyTask("demo-single");
  const plan = report.state.retrievalPlan;
  const text = report.state.disclosure.technicalSolution;
  plan.features = [{ ...plan.features[0], text }];
  plan.targetStructure.features = [{ ...plan.targetStructure.features[0], text }];
  plan.targetStructure.relations = [];
  plan.routes = [{
    ...plan.routes[0], label: text,
    keywords: plan.routes.flatMap(route => route.keywords),
    keywordGroups: plan.routes.flatMap(route => route.keywordGroups),
    searchMode: "keywords_ipc", searchModes: ["keywords_ipc"], ipcCodes: ["G01S"],
  }];
  const { page, button, dialog, submissions, errors } = await openReport(t, report);
  await button("按词组组合").click();
  const connector = dialog.getByRole("combobox", { name: "连接方式" });
  const preview = dialog.locator('[aria-label="组合预览"]');
  assert.equal(await connector.inputValue(), "AND");
  assert.match(await preview.innerText(), /移动机器人.* AND .*激光雷达.* AND .*惯性测量单元.* AND .*融合定位/);
  assert.equal(await dialog.getByText("推荐组合", { exact: true }).count(), 0);
  await selectSensorPair(dialog);
  const expected = '((("激光雷达" OR "LiDAR") AND ("惯性测量单元" OR "IMU")) AND (G01S))';
  assert.equal(await preview.innerText(), expected);
  await connector.selectOption("OR");
  assert.equal(await preview.innerText(), '((("激光雷达" OR "LiDAR" OR "惯性测量单元" OR "IMU")) AND (G01S))');
  await connector.selectOption("AND");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  assert.equal(await page.locator("#manual-query").inputValue(), expected);
  assert.deepEqual(submissions, []);
  assert.deepEqual(errors, []);
});

test("独立检索式从旧历史调整组合，在新标签页带入三项交叉式，原记录不被改写", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    reducedMotion: "reduce", viewport: { width: 375, height: 760 },
  });
  context.setDefaultTimeout(12000);
  const { state } = strategyTask("old");
  const history = {
    fileName: "技术方案", selectedTemplate: "keywords-only",
    formula: '("移动机器人")', keywords: ["移动机器人"], ipcList: [],
    results: [], total: 0, confirmed: true,
    featureSearch: { retrievalPlan: state.retrievalPlan, disclosure: state.disclosure, warnings: [] },
  };
  const requests = [], errors = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  await context.route("**/api/**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/agent/conversations/old") return route.fulfill({ json: {
      conversation: { id: "old", type: "search_formula" }, searchResults: history,
    } });
    if (path === "/api/report/ipc-meanings") return route.fulfill({ json: { descriptions: {}, ancestors: {} } });
    if (req.method() !== "GET") requests.push(path);
    return route.fulfill({ json: { items: [] } });
  });
  const page = await context.newPage();
  await page.goto("/patent-search-formula?conversationId=old");
  const button = name => page.getByRole("button", { name, exact: true });
  await button("调整检索条件").click();
  await button("组合检索式并应用").click();
  const dialog = page.getByRole("dialog", { name: "选择检索式" });
  await dialog.getByRole("checkbox", { name: /L1-01/ }).uncheck();
  await dialog.getByRole("combobox", { name: "连接方式" }).selectOption("AND");
  assert.equal(await dialog.getByText("推荐组合", { exact: true }).count(), 0);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const formula = await dialog.locator('[aria-label="组合预览"]').innerText();
  assert.match(formula, /激光雷达.* AND .*惯性测量单元.* AND .*融合定位/);
  assert.doesNotMatch(formula, /移动机器人|G01C/);
  const popup = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  const workbench = await popup;
  await workbench.waitForURL("**/patent-search");
  assert.equal(await workbench.getByLabel("完整检索式", { exact: true }).inputValue(), formula);
  await workbench.getByRole("group", { name: "语义检索输入" }).getByText("AND", { exact: true }).first().waitFor();
  assert.equal(await workbench.getByLabel("语义候选上限").count(), 0);
  assert.ok(await button("组合检索式并应用").isVisible());
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
});

test("删除部分或全部语义特征，可改用自由输入并独立重置，原式和 IPC 不受影响", async t => {
  const { page, button, errors } = await openReport(t, strategyTask("demo-delete-semantic"));
  await selectSensorPair(page);
  await button("生成检索式").click();
  const query = page.locator("#manual-query");
  const original = await query.inputValue();
  const ipc = page.locator("#common-ipc");
  await ipc.fill("G01B");
  const reset = button("重置语义检索输入");
  const manual = page.locator("#semantic-query");
  const list = page.getByRole("group", { name: "语义检索输入" });
  const rows = () => list.getByRole("textbox").evaluateAll(nodes => nodes.map(el => el.value));
  let submitted;
  await page.route("**/api/agent/reports", route => {
    submitted = route.request().postDataJSON().manualSearch;
    return route.fulfill({ status: 422, json: { error: "测试到提交为止" } });
  });
  const submit = () => Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  await list.waitFor();
  assert.equal(await reset.count(), 0);
  assert.equal(await button("编辑检索条件").count(), 0);
  if (process.env.CONDITION_SCREENSHOTS)
    await page.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/semantic.png" });
  await button("删除 L1-02 语义输入").click();
  assert.deepEqual(await rows(), ["惯性测量单元"]);
  assert.equal(await list.getByText("AND", { exact: true }).count(), 0);
  assert.ok(await reset.isVisible());
  await submit();
  assert.equal(submitted.exploration.semanticText, "惯性测量单元");
  assert.equal(submitted.formulaLabels.features[0].vectorText, null);
  assert.equal(submitted.formula, original);
  await button("删除 L1-03 语义输入").click();
  assert.equal(await manual.inputValue(), "");
  await submit();
  assert.equal(submitted.exploration.mode, "formula");
  assert.equal(submitted.exploration.semanticText, "");
  const custom = "基于相机标定结果进行多传感器时间同步";
  await manual.fill(custom);
  await submit();
  assert.equal(submitted.exploration.mode, "hybrid");
  assert.equal(submitted.exploration.semanticText, custom);
  assert.equal(submitted.formula, original);
  await reset.click();
  assert.deepEqual(await rows(), ["激光雷达", "惯性测量单元"]);
  assert.equal(await reset.count(), 0);
  assert.equal(await ipc.inputValue(), "G01B");
  await page.setViewportSize({ width: 375, height: 740 });
  await button("清空语义检索输入").click();
  await manual.fill(custom);
  await query.fill("");
  assert.equal(await button("解除特征关联").count(), 0);
  await submit();
  assert.equal(submitted.exploration.mode, "semantic");
  assert.equal(submitted.exploration.semanticText, custom);
  await query.fill("标定 AND G01C");
  if (process.env.CONDITION_SCREENSHOTS)
    await page.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/semantic-manual.png" });
  await reset.click();
  assert.deepEqual(await rows(), ["激光雷达", "惯性测量单元"]);
  assert.equal(await query.inputValue(), "标定 AND G01C");
  assert.equal(await ipc.inputValue(), "G01B");
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
});

test("生成后可独立编辑语义输入和检索式，切换 IPC 方式不覆盖手工输入", async t => {
  const { page, button, errors } = await openReport(t, strategyTask("demo-execution"));
  await selectSensorPair(page);
  await button("生成检索式").click();
  const input = page.locator("#manual-query");
  assert.equal(await page.getByRole("group", { name: "检索执行方式" }).count(), 0);
  assert.equal(await page.getByRole("checkbox", { name: "整体技术方案语义检索" }).count(), 0);
  const vector = page.getByLabel("L1-02 语义检索输入", { exact: true });
  const original = await input.inputValue();
  const bounds = await Promise.all([page.locator("#common-ipc"), vector, input, button("检索专利")].map(locator => locator.boundingBox()));
  for (let i = 1; i < bounds.length; i++) assert.ok(bounds[i].y >= bounds[i - 1].y + bounds[i - 1].height);
  await vector.fill("激光雷达点云配准");
  assert.equal(await input.inputValue(), original);
  assert.equal(await button("编辑检索条件").count(), 0);
  assert.match(await input.inputValue(), /G01S/);
  await input.fill("标定 AND G01C");
  await page.locator("#common-ipc").fill("G01B");
  await page.getByLabel("附加 IPC 匹配方式").selectOption("prefer");
  let query;
  await page.route("**/api/agent/reports", route => {
    query = route.request().postDataJSON().manualSearch;
    return route.fulfill({ status: 422, json: { error: "已截获检索请求" } });
  });
  const submit = () => Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  await submit();
  assert.equal(query.formula, "标定 AND G01C");
  assert.equal(query.exploration.mode, "hybrid");
  assert.equal(query.exploration.ipcPolicy, "prefer");
  assert.equal(query.exploration.semanticText, "激光雷达点云配准\n惯性测量单元");
  assert.equal(query.formulaLabels.features[0].title, "激光雷达");
  assert.equal(query.formulaLabels.features[0].vectorText, "激光雷达点云配准");
  assert.equal(query.exploration.includeSolution, undefined);
  await input.fill("");
  await submit();
  assert.equal(query.formula, undefined);
  assert.equal(query.exploration.mode, "semantic");
  assert.equal(query.formulaLabels.connector, "AND");
  await vector.fill("点云测距与配准");
  await button("使用生成的检索式").click();
  assert.equal(await input.inputValue(), original);
  assert.equal(await vector.inputValue(), "点云测距与配准");
  await button("清空条件").click();
  // 清空后下一帧会把焦点交给检索式，等焦点稳定再输入，防止文本落入另一个框。
  await page.waitForFunction(() => document.activeElement?.id === "manual-query");
  await page.locator("#semantic-query").fill("多传感器同步采样进行融合定位");
  assert.equal(await input.inputValue(), "");
  await submit();
  assert.equal(query.exploration.mode, "semantic");
  assert.equal(query.exploration.semanticText, "多传感器同步采样进行融合定位");
  assert.equal(query.formulaLabels, undefined);
  assert.deepEqual(errors, []);
});

test("检索类型随所选词与 IPC 更新，独立预览并按技术特征保存，提交保留分支", async t => {
  const report = strategyTask("demo-multiple-types");
  const { page, button, errors } = await openReport(t, report);
  const dialog = page.getByRole("dialog", { name: "编辑检索条件" });
  const feature = dialog.getByRole("combobox", { name: "技术特征" });
  const types = dialog.getByRole("group", { name: "检索式类型" });
  const box = name => dialog.getByRole("checkbox", { name, exact: true });
  const checked = () => types.getByRole("checkbox").evaluateAll(items => items.map(item => item.checked));
  await button("编辑检索条件").click();
  assert.deepEqual(await checked(), [true, false, false]);
  assert.ok(await box("仅 IPC").isDisabled());
  assert.ok(await box("关键词 + IPC").isDisabled());
  await box("仅关键词").click();
  await page.getByText("请至少选择一种检索式类型", { exact: true }).waitFor();
  assert.deepEqual(await checked(), [true, false, false], "最后一种可用检索式不能被取消");
  await feature.selectOption("route-F2");
  assert.deepEqual(await checked(), [true, true, true]);
  assert.equal(await dialog.locator("textarea[readonly]").count(), 3);
  const labels = ["仅关键词", "关键词 + IPC", "仅 IPC"];
  const original = await dialog.locator("textarea[readonly]").evaluateAll(rows => rows.map(r => r.value));
  // 切换时先选后取消，覆盖七种非空组合，预览顺序应始终与类型一致。
  for (const mask of [1, 2, 3, 4, 5, 6, 7]) {
    for (const selected of [true, false]) {
      for (const [index, label] of labels.entries()) {
        if (Boolean(mask & (1 << index)) === selected) await box(label).setChecked(selected);
      }
    }
    assert.deepEqual(await dialog.locator("textarea[readonly]").evaluateAll(rows => rows.map(r => r.value)),
      original.filter((_, index) => mask & (1 << index)));
  }
  if (process.env.CONDITION_SCREENSHOTS)
    await dialog.screenshot({ path: process.env.CONDITION_SCREENSHOTS + "/types.png" });
  await box("L1-02 选用关键词 LiDAR").uncheck();
  await dialog.getByRole("tab", { name: "检索字段" }).click();
  assert.equal(await box("LiDAR 摘要").count(), 0);
  await box("激光雷达 摘要").check();
  const previews = () => dialog.locator("textarea[readonly]").evaluateAll(rows => rows.map(r => r.value));
  assert.deepEqual(await previews(), ['(AB="激光雷达")', '(AB="激光雷达") AND (G01S17/00 OR G01S17/89)', '(G01S17/00 OR G01S17/89)']);
  await dialog.getByRole("tab", { name: "IPC 分类号" }).click();
  await box("L1-02 限定 IPC G01S17/89").uncheck();
  await box("L1-02 限定 IPC G01S17/00").uncheck();
  assert.deepEqual(await checked(), [true, false, false]);
  await box("L1-02 限定 IPC G01S17/89").check();
  assert.deepEqual(await checked(), [true, true, true]);
  await box("仅关键词").uncheck();
  await box("关键词 + IPC").uncheck();
  assert.deepEqual(await previews(), ["(G01S17/89)"]);
  await feature.selectOption("route-F3");
  await box("仅 IPC").uncheck();
  await feature.selectOption("route-F2");
  assert.deepEqual(await checked(), [false, false, true]);
  await button("应用修改").click();
  await button("编辑检索条件").click();
  await feature.selectOption("route-F2");
  assert.deepEqual(await checked(), [false, false, true]);
  await button("取消").click();
  await button("生成检索式").click();
  let submitted;
  await page.route("**/api/agent/reports", route => {
    submitted = route.request().postDataJSON().manualSearch;
    return route.fulfill({ status: 422, json: { error: "已截获检索请求" } });
  });
  await Promise.all([page.waitForResponse("**/api/agent/reports"), button("检索专利").click()]);
  const sets = submitted.formulaLabels.features.map(f => f.formulaSet);
  assert.deepEqual(sets.map(s => s.modes), [["keywords"], ["ipc"], ["keywords", "keywords_ipc"], ["keywords"]]);
  assert.deepEqual(sets[1].ipcCodes, ["G01S17/89"]);
  assert.doesNotMatch(submitted.formula, /LiDAR|激光雷达|G01S17\/00/);
  assert.match(submitted.exploration.semanticText, /激光雷达/);
  assert.deepEqual(errors, []);
});
