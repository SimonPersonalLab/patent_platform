const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { workspaceDraftSchema } = require("../../src/modules/report/domain/workspace-draft.ts");

test("同一条历史保留各模块最后一页和草稿，重新检索和生成检索式不覆盖原报告", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(6000);
  const conversationId = "history";
  const text = "在电池模组的两端分别设置温度传感器，根据检测的温度差调整冷却流量。";
  const item = { id: "D1", title: "原始文献", docNumber: "212485369", kind: "U", ipcCodes: [], abstract: "冷却" };
  const strategy = { topic: "电池冷却", keywords: ["冷却"], ipcCodes: [] };
  const makeTask = (id, stage, state) => ({
    id, conversationId, workflowRunId: id, currentStage: stage, state,
    status: stage === "completed" ? "completed" : "awaiting_approval",
    pendingApproval: stage === "completed" ? null : { kind: stage, data: state },
  });
  const old = makeTask("completed", "completed", {
    disclosure: { technicalSolution: text }, strategy, generatedFormula: "冷却",
    searchResult: { items: [item], total: 1 }, selectedPatentIds: ["D1"], classifications: [],
    evaluationConfirmation: { proposalName: "旧提案", isUsedOnProduct: true, isStandardEssentialPatent: false },
    evaluation: { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" }, conclusion: "原报告结论",
  });
  let current = old, draft, revision = 0;
  const tasks = [old], roles = { formula: old.id, search: old.id, report: old.id };
  const errors = [], submissions = [], exports = [];
  page.on("pageerror", e => errors.push(e.message));
  const empty = route => route.fulfill({ json: { items: [] } });
  await page.route("**/api/agent/conversations?summary=1", empty);
  await page.route("**/api/agent/disclosures", empty);
  await page.route("**/api/agent/reports/*/back", route => {
    errors.push("仅切换页面时不能回退工作流");
    return route.abort();
  });
  await page.route("**/api/agent/reports/workspace", route => {
    const body = route.request().postDataJSON();
    const parsed = workspaceDraftSchema.safeParse(body.draft);
    if (!parsed.success || revision !== body.revision || body.conversationId !== conversationId) {
      errors.push(parsed.error?.issues ?? body.revision);
      return route.fulfill({ status: 409, json: { error: "保存失败" } });
    }
    draft = parsed.data;
    return route.fulfill({ json: { revision: ++revision } });
  });
  await page.route("**/api/agent/reports?conversationId=history", route => route.fulfill({ json: {
    report: current, workspace: { revision, draft, roles, tasks: tasks.filter(task => task !== current) },
  } }));
  await page.route("**/api/agent/patent-search-strategy", route => route.fulfill({ json: {
    disclosure: { technicalSolution: "新提取的方案" }, strategy: { ...strategy, topic: "新检索主题" }, generatedFormula: "冷却",
  } }));
  await page.route("**/api/agent/reports", route => {
    const body = route.request().postDataJSON();
    submissions.push(body);
    if (body.manualSearch) {
      const items = Array.from({ length: 40 }, (_, i) => ({ ...item, id: "D" + (i + 1), title: "新文献" + (i + 1) }));
      current = makeTask("new-search", "document-selection", { manualSearch: body.manualSearch,
        disclosure: { technicalSolution: body.technicalSolution }, searchResult: { items, total: items.length } });
      roles.search = current.id;
    } else {
      current = makeTask("new-formula", "strategy", body);
      roles.formula = current.id;
    }
    tasks.push(current);
    return route.fulfill({ json: { report: current, conversation: { id: conversationId } } });
  });
  await page.route("**/api/agent/reports/*/export", route => {
    exports.push(route.request().url().split("/").at(-2));
    return route.fulfill({ contentType: "application/octet-stream", body: "test" });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const tab = name => page.getByRole("tab", { name }).click();
  const click = name => button(name).click();
  const source = page.getByLabel("技术方案文本");
  const topic = page.locator("#report-search-topic");
  const query = page.locator("#manual-query");
  const proposal = page.locator("#report-proposal-name");
  const filter = page.getByRole("searchbox", { name: "筛选本次结果" });
  async function reopen(until) {
    for (let i = 0; i < 60 && !until(draft) && !errors.length; i++) await new Promise(done => setTimeout(done, 50));
    assert.deepEqual(errors, []);
    assert.ok(until(draft), "尚未写入当前模块及其页面");
    await page.reload();
  }

  await page.goto("/report?conversationId=history");
  await click("确认提案评估");
  await proposal.fill("评估草稿");
  await click("复核文献比对");
  await click("报告材料");
  await page.getByText(/原始文献/).first().waitFor();
  await tab("专利检索");
  await click("专利检索结果");
  await click("专利检索");
  await query.fill("温度反馈");
  await click("高级筛选");
  await page.getByLabel("申请人", { exact: true }).fill("测试企业");
  await click("应用筛选");
  await click("检索专利");
  await filter.fill("新文献");
  await click("下一页");
  await page.getByRole("checkbox", { name: /选择专利/ }).first().check();
  await tab("生成报告");
  await page.getByText(/原始文献/).first().waitFor();
  await click("复核文献比对");
  await click("确认提案评估");
  assert.equal(await proposal.inputValue(), "评估草稿");
  await tab("生成检索式");
  await click("检索式");
  await click("技术方案");
  await source.fill(text + "原文补充。");
  await click("生成检索式");
  await topic.waitFor();
  assert.equal(await topic.inputValue(), "新检索主题");
  await topic.fill("编辑后主题");
  await click("技术方案");
  await source.fill("未提交的新技术方案");
  await reopen(d => d?.formula.text === "未提交的新技术方案");
  await source.waitFor();
  assert.equal(await source.inputValue(), "未提交的新技术方案");
  await click("检索式");
  assert.equal(await topic.inputValue(), "编辑后主题");
  await tab("专利检索");
  assert.equal(await filter.inputValue(), "新文献");
  assert.ok(await button("上一页").isEnabled());
  assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).first().isChecked());
  await click("专利检索");
  assert.equal(await query.inputValue(), "温度反馈");
  assert.match(await page.getByRole("list", { name: "当前筛选条件" }).innerText(), /测试企业/);
  await query.fill("未提交的检索条件");
  await tab("生成报告");
  assert.equal(await proposal.inputValue(), "评估草稿");
  await click("报告预览");
  await reopen(d => d?.tool === "report" && d.report.view === "preview");
  await page.getByText("原报告结论").waitFor();
  await Promise.all([page.waitForEvent("download"), click("下载 Word 文件")]);
  await tab("专利检索");
  assert.equal(await query.inputValue(), "未提交的检索条件");
  await click("专利检索结果");
  await click("带入报告");
  await page.getByText(/新文献/).first().waitFor();
  await click("复核文献比对");
  await click("确认提案评估");
  await click("报告预览");
  await page.getByText("原报告结论").waitFor();
  assert.deepEqual(exports, [old.id]);
  assert.deepEqual(submissions.map(body => body.conversationId), [conversationId, conversationId]);
  assert.equal(submissions[0].manualSearch.applicant, "测试企业");
  assert.deepEqual(errors, []);
});

test("侧栏旧检索式进入三模块，可恢复原文文件和检索条件，切换历史不串数据", async t => {
  const { legacyReportTask } = require("../../src/modules/report/server/legacy-workspace.ts");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(6000);
  const items = [
    { id: "old", title: "旧检索式历史", type: "search_formula", hasSearchSnapshot: true },
    { id: "other", title: "旧检索条件历史", type: "search", hasSearchSnapshot: true },
  ];
  const records = items.map((item, index) => ({
    report: legacyReportTask({ ...item, resourceId: "owner", searchResults: index === 0
      ? { formula: '"新风系统"', keywords: ["新风系统"], results: [] }
      : { strategy: { topic: "空调", keywords: [], formula: "空调", applicant: "另一家企业" }, items: [] } }),
    workspace: { revision: 0 },
  }));
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/agent/conversations?summary=1", route => route.fulfill({ json: { items } }));
  await page.route("**/api/agent/disclosures", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/agent/reports/workspace", route => {
    const { conversationId, draft, revision } = route.request().postDataJSON();
    const parsed = workspaceDraftSchema.safeParse(draft);
    const record = records.find(entry => entry.report.conversationId === conversationId);
    if (!parsed.success || record.workspace.revision !== revision) {
      errors.push(parsed.error?.issues ?? revision);
      return route.fulfill({ status: 400, json: { error: "保存失败" } });
    }
    record.workspace = { draft: parsed.data, revision: revision + 1 };
    return route.fulfill({ json: { revision: revision + 1 } });
  });
  for (const record of records) {
    await page.route("**/api/agent/reports?conversationId=" + record.report.conversationId,
      route => route.fulfill({ json: record }));
  }
  await page.goto("/report");
  const open = index => page.getByTitle(items[index].title).click();
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const tab = name => page.getByRole("tab", { name }).click();
  await open(0);
  await click("技术方案");
  await click("上传交底书");
  await page.locator("#report-disclosure-file").setInputFiles({
    name: "通风方案.txt", mimeType: "text/plain", buffer: Buffer.from("新风系统交底书内容"),
  });
  await tab("专利检索");
  await page.locator("#manual-query").fill("新风系统 AND 热回收");
  await tab("生成检索式");
  await page.getByText("通风方案.txt").waitFor();
  await open(1);
  await click("专利检索");
  assert.equal(await page.locator("#manual-query").inputValue(), "空调");
  await page.getByText(/申请人 另一家企业/).first().waitFor();
  await tab("生成检索式");
  assert.equal(await page.getByLabel("技术方案文本").inputValue(), "");
  assert.ok(await page.getByRole("button", { name: "检索式", exact: true }).isDisabled());
  await open(0);
  await page.getByText("通风方案.txt").waitFor();
  await page.waitForURL("**/report?conversationId=old");
  await page.reload();
  await page.getByText("通风方案.txt").waitFor();
  await click("检索式");
  await page.getByRole("heading", { name: "检索式", level: 2, exact: true }).waitFor();
  const savedSearch = page.waitForResponse(response =>
    response.url().endsWith("/reports/workspace") && response.request().postDataJSON().draft.tool === "search");
  await tab("专利检索");
  assert.equal(await page.locator("#manual-query").inputValue(), "新风系统 AND 热回收");
  await savedSearch;
  // 最后一次输入尚未提交时立即刷新，即使浏览器丢掉离页请求也应正常恢复。
  await page.route("**/api/agent/reports/workspace", route => route.abort());
  await page.locator("#manual-query").fill("刷新前最后一次编辑");
  await page.reload();
  assert.equal(await page.locator("#manual-query").inputValue(), "刷新前最后一次编辑");
  await page.goto("/?reportId=old");
  assert.equal(await page.locator("#manual-query").inputValue(), "刷新前最后一次编辑");
  await tab("生成检索式");
  await click("技术方案");
  await page.getByText("通风方案.txt").waitFor();
  assert.deepEqual(errors, []);
});
