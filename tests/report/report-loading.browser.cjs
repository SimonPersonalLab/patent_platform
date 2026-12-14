const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("生成报告四页在提交和后台轮询期间保留原表单、草稿和标题下的加载提示", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  const patent = { id: "p1", title: "电池冷却装置", docNumber: "212485369", kind: "U", ipcCodes: [] };
  const solution = "电池两端装有温度传感器，控制器按两端温差调整水泵转速。";
  const rows = [{ patent, classification: { category: "A", featureMappings: [],
    comparisonSummary: { similarities: "均采用温度传感器", differences: "水泵控制方式不同" } } }];
  const facts = { proposalName: "电池温差控制", isUsedOnProduct: true, isStandardEssentialPatent: false };
  const state = { directReport: true, disclosure: { technicalSolution: solution }, additionalPatents: [patent] };
  const task = { id: "report", conversationId: "history", workflowRunId: "run", state };
  const panel = page.locator("#report-tool-panel");
  const button = name => panel.getByRole("button", { name, exact: true });
  const loading = panel.locator('[data-loading="true"]:visible');
  let submit, poll;
  const exporting = Promise.withResolvers();
  await page.route("**/api/agent/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/materials/lookup")) return route.fulfill({ json: { publications: [patent] } });
    if (path.endsWith("/workspace")) return route.fulfill({ json: { revision: req.postDataJSON().revision + 1 } });
    if (path.endsWith("/direct") || path.endsWith("/resume")) return route.fulfill(await submit.promise);
    if (req.headers()["x-report-poll"]) return route.fulfill(await poll.promise);
    if (path.endsWith("/export")) return route.fulfill(await exporting.promise);
    return route.fulfill({ json: { items: [] } });
  });

  // 分别暂停提交请求和第一次轮询，确保切换到后台任务后仍是原来的控件。
  async function advance(view, action, field, stage, next, data) {
    submit = Promise.withResolvers();
    poll = Promise.withResolvers();
    const original = await field.elementHandle();
    const read = el => el.value || el.textContent;
    const value = await original.evaluate(read);
    const check = async () => {
      await loading.waitFor();
      assert.ok(await panel.locator("header").filter({ has: page.locator("#report-" + view + "-label") })
        .locator('p + [data-loading="true"]').isVisible(), view + " 的提示位于标题说明下方");
      assert.ok(await original.isVisible(), view + " 保留原控件");
      assert.equal(await original.evaluate(read), value);
      assert.ok(await field.isDisabled(), view + " 禁用编辑");
      assert.equal(await panel.locator('button:visible:enabled:not([aria-disabled="true"]), input:visible:enabled, textarea:visible:enabled').count(), 0);
    };
    await button(action).click();
    await check();
    const polling = page.waitForRequest(req => req.headers()["x-report-poll"] === "1");
    submit.resolve({ json: { conversation: { id: task.conversationId }, report: { ...task, status: "active", currentStage: stage } } });
    await polling;
    await check();
    poll.resolve({ json: { report: next
      ? { ...task, currentStage: next, status: "awaiting_approval", pendingApproval: { kind: next, data } }
      : { ...task, currentStage: "completed", status: "completed" } } });
    if (next) await loading.waitFor({ state: "hidden" });
  }

  await page.goto("/report");
  await page.getByRole("tab", { name: "生成报告" }).click();
  const target = page.locator("#report-target-solution");
  await target.fill(solution);
  await page.locator("#report-numbers").fill("CN212485369U");
  await button("添加公开号").click();
  await advance("materials", "生成检索报告", target, "classify-report-documents", "classification-review", rows);

  const category = panel.getByRole("combobox", { name: patent.title + "的专利类型" });
  await category.click();
  await page.getByRole("option", { name: "X", exact: true }).click();
  state.classifications = [{ ...rows[0], classification: { ...rows[0].classification, category: "X" } }];
  await advance("review", "确认比对，评估提案", category, "classification-review", "evaluation-input", { evaluationDraft: facts });

  const name = page.locator("#report-proposal-name");
  await name.fill("修订后的电池温差控制");
  state.evaluationConfirmation = { ...facts, proposalName: await name.inputValue() };
  state.evaluation = { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" };
  state.conclusion = "建议补充控制条件。";
  await advance("evaluation", "生成报告预览", name, "evaluation-input", "final-report", state);

  const field = page.locator("#final-report-conclusion");
  await field.fill("补充水泵转速调节条件。");
  state.conclusion = await field.inputValue();
  await advance("preview", "下载 Word 文件", field, "final-report");
  await page.getByRole("status", { name: "正在下载 Word 文件…" }).waitFor();
  assert.ok(await panel.getByText(state.conclusion, { exact: true }).isVisible());
  assert.ok(await button("正在准备 Word 文件…").isDisabled());
  exporting.resolve({ status: 500, json: { error: "导出失败，请重试" } });
  await page.getByText("导出失败，请重试").waitFor();
  assert.ok(await button("下载 Word 文件").isEnabled());
  assert.ok(await panel.getByText(state.conclusion, { exact: true }).isVisible());
  assert.deepEqual(errors, []);
});

test("重新打开后台处理中的报告时，显示提交时的页面和同一阶段的草稿", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(8000);
  const report = {
    id: "report", conversationId: "history", workflowRunId: "run", status: "active", currentStage: "evaluation-input",
    state: { disclosure: { inventionName: "电池模组" }, classifications: [] },
  };
  const checkpoint = "report/run/evaluation-input/awaiting_approval";
  const evaluation = { proposalName: "电池模组冷却系统", isUsedOnProduct: true, isStandardEssentialPatent: false };
  const draft = {
    checkpoint, tool: "report",
    formula: { id: null, mode: "text", keywords: "", text: null, confirmed: "", view: "source" },
    search: { id: null, query: null, selection: [], page: 1, filter: "", onlySelected: false, view: "conditions" },
    report: { id: report.id, checkpoint, sourceId: report.id, ids: [], view: "evaluation", evaluation,
      solution: null, numbers: "", uploads: [], categories: [], targetEdits: [], conclusion: "" },
  };
  await page.route("**/api/agent/**", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/agent/reports?conversationId=history", route =>
    route.fulfill({ json: { report, workspace: { revision: 1, draft } } }));
  await page.goto("/report?conversationId=history");
  await page.getByRole("heading", { name: "确认提案评估" }).waitFor();
  const name = page.locator("#report-proposal-name");
  assert.equal(await name.inputValue(), evaluation.proposalName);
  assert.ok(await name.isDisabled());
  assert.ok(await page.getByRole("status", { name: "正在生成报告预览…" }).isVisible());
});
