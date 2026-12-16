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
    // F2 启用两个 IPC，F3 留有一个尚未启用的候选。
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

test("推荐组合可按特征调整、取消，确认后保留同义词与 IPC 条件且不自动检索", async t => {
  const { page, button, dialog, submissions, errors } = await openReport(t, strategyTask("demo-combinations"));
  const pair = dialog.getByRole("group", { name: "推荐组合" }).getByRole("button", { name: "L1-02 AND L1-03", exact: true });
  const boxes = dialog.getByRole("group", { name: "候选检索式" }).getByRole("checkbox");
  const checked = () => boxes.evaluateAll(items => items.map(item => item.checked));
  const connector = dialog.getByRole("combobox", { name: "连接方式" });
  const preview = dialog.locator('[aria-label="组合预览"]');
  const expression = () => preview.evaluate(element => (element.value ?? element.textContent).trim());
  const b = '((("激光雷达" OR "LiDAR")) AND (G01S17/00 OR G01S17/89))';
  const c = '((("惯性测量单元" OR "IMU")))';
  const expected = b + " AND " + c;

  await button("生成检索式").click();
  await pair.waitFor();
  assert.deepEqual(await checked(), [true, true, true, true]);
  assert.equal(await connector.inputValue(), "OR");
  await pair.click();
  assert.deepEqual(await checked(), [false, true, true, false]);
  assert.equal(await connector.inputValue(), "AND");
  assert.equal(await expression(), expected);

  await boxes.first().check();
  assert.equal(await expression(), '(("移动机器人")) AND ' + expected);
  await connector.selectOption("OR");
  assert.equal(await expression(), '(("移动机器人")) OR ' + b + " OR " + c);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await button("生成检索式").click();
  await pair.waitFor();
  assert.deepEqual(await checked(), [true, true, true, true]);
  assert.equal(await connector.inputValue(), "OR");

  await pair.click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await button("文本编辑").click();
  assert.equal(await page.locator("#manual-query").inputValue(), expected);
  assert.ok(await button("检索专利").isEnabled());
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
    searchMode: "keywords_ipc", ipcCodes: ["G01S"],
  }];
  const { page, button, dialog, submissions, errors } = await openReport(t, report);
  await button("生成检索式").click();
  const connector = dialog.getByRole("combobox", { name: "连接方式" });
  const preview = dialog.locator('[aria-label="组合预览"]');
  assert.equal(await connector.inputValue(), "AND");
  assert.match(await preview.innerText(), /移动机器人.* AND .*激光雷达.* AND .*惯性测量单元.* AND .*融合定位/);
  await button("激光雷达 AND 惯性测量单元").click();
  const expected = '((("激光雷达" OR "LiDAR") AND ("惯性测量单元" OR "IMU")) AND (G01S))';
  assert.equal(await preview.innerText(), expected);
  await connector.selectOption("OR");
  assert.equal(await preview.innerText(), '((("激光雷达" OR "LiDAR" OR "惯性测量单元" OR "IMU")) AND (G01S))');
  await connector.selectOption("AND");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await button("文本编辑").click();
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
  await button("L1-02 AND L1-03 AND L1-04").click();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const formula = await dialog.locator('[aria-label="组合预览"]').innerText();
  assert.match(formula, /激光雷达.* AND .*惯性测量单元.* AND .*融合定位/);
  assert.doesNotMatch(formula, /移动机器人|G01C/);
  const popup = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  const workbench = await popup;
  await workbench.waitForURL("**/patent-search");
  assert.equal(await workbench.getByLabel("完整检索式", { exact: true }).inputValue(), formula);
  assert.ok(await button("组合检索式并应用").isVisible());
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
});
