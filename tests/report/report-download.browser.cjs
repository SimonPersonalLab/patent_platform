const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const AdmZip = require("adm-zip");
require("../helpers/register.cjs");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const { generateReportDocumentFromTemplate } = require("../../src/modules/report/server/services/template-export/service.ts");

// 模拟任务状态和网络错误，用项目模板生成实际下载的 Word 文档。
test("预览页一键保存结论、下载 Word 并停留在预览，打开历史记录不会自动下载", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
  page.setDefaultTimeout(10000);
  const proposalName = "电池温度控制装置";
  const inputs = [
    { label: "L1-01", title: "温度传感器", formula: '"温度传感器"', vectorText: "分别采集电池模组进出口的温度并计算温差" },
    { label: "L1-02", title: "已删除的特征", formula: '"电池"', vectorText: null },
    { label: "L1-03", title: "根据温差调节冷却液各支路的流量", formula: '"冷却流量"' },
  ];
  const formula = inputs.map(input => "(" + input.formula + ")").join(" AND ");
  const state = {
    disclosure: { inventionName: "初始名称" }, generatedFormula: "已被修改的旧式",
    manualSearch: { formula, formulaLabels: { features: inputs, formula, connector: "AND" }, keywords: [], ipcCodes: [],
      exploration: { mode: "hybrid", semanticText: inputs[0].vectorText + "\n" + inputs[2].title,
        solutionText: "仅供报告比对的交底书原文", ipcPolicy: "strict", ipc: "H01M" } },
    searchResult: { items: [], total: 51, exploration: { status: "ready", keyword: 39, semantic: 20, both: 8 } },
    evaluationConfirmation: { proposalName, isUsedOnProduct: true, isStandardEssentialPatent: false },
    evaluation: { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" },
    classifications: [
      { patent: { id: "p1", title: "已纳入的温控文献", docNumber: "CN210576040U" }, classification: { category: "A", featureMappings: [] } },
      { patent: { id: "p2", title: "已排除的电池文献", docNumber: "CN210778873U" }, classification: { category: "EXCLUDE", featureMappings: [] } },
    ],
    additionalPatents: [{ id: "p2", title: "已排除的电池文献", docNumber: "CN210778873U" }],
    conclusion: "原始结论",
  };
  const task = { id: "report", conversationId: "history", workflowRunId: "run", currentStage: "final-report", state };
  let report = { ...task, status: "awaiting_approval", pendingApproval: { kind: "final-report", data: state } };
  const approvals = [], exports = [], downloads = [];
  let rejectApproval = true, rejectDownload = false;
  page.on("download", file => downloads.push(file));
  const empty = route => route.fulfill({ json: { items: [] } });
  await page.route("**/api/agent/reports/workspace", route => route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } }));
  await page.route("**/api/agent/conversations?summary=1", empty);
  await page.route("**/api/agent/disclosures", empty);
  await page.route("**/api/agent/reports?conversationId=history", route => {
    if (report.status === "active") {
      report = { ...task, status: "completed", currentStage: "completed",
        state: { ...state, conclusion: approvals.at(-1).data.conclusion } };
    }
    return route.fulfill({ json: { report } });
  });
  await page.route("**/api/agent/reports/report/resume", route => {
    approvals.push(route.request().postDataJSON());
    if (rejectApproval) return route.fulfill({ status: 409, json: { error: "结论保存失败" } });
    report = { ...task, status: "active" };
    return route.fulfill({ json: { report } });
  });
  await page.route("**/api/agent/reports/report/export", async route => {
    exports.push(report.status);
    if (rejectDownload) return route.fulfill({ status: 500, json: { error: "报告导出失败" } });
    return route.fulfill({
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      body: await generateReportDocumentFromTemplate(buildReportData(report.state)),
    });
  });
  await page.goto("/report?conversationId=history");
  const button = page.getByRole("button", { name: "下载 Word 文件", exact: true });
  const field = page.locator("#final-report-conclusion");
  const verifyPreview = async () => {
    await page.getByRole("heading", { name: "报告预览", level: 2, exact: true }).waitFor();
    const nav = page.getByRole("navigation", { name: "当前功能步骤" });
    assert.equal(await nav.getByRole("button").count(), 4);
    assert.equal(await nav.locator('[aria-current="step"]').getAttribute("aria-label"), "报告预览");
    assert.ok(await nav.getByRole("button", { name: "确认提案评估" }).isVisible());
    assert.equal(await page.getByRole("button", { name: "返回提案评估" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "报告已完成" }).count(), 0);
  };
  await verifyPreview();
  const info = page.getByRole("region", { name: "检索信息", exact: true });
  const verifySearch = async () => {
    const content = await info.innerText();
    for (const text of ["检索式检索", formula, "命中 39 篇", "语义检索", "命中 20 篇", "特征关系 AND",
      "L1-01", inputs[0].vectorText, "L1-03", inputs[2].title, "共同命中 8 篇，去重后共 51 篇", "H01M"])
      assert.ok(content.includes(text), text);
    assert.doesNotMatch(content, /L1-02|已删除的特征|已被修改的旧式|交底书原文/);
  };
  await verifySearch();
  const contents = page.getByRole("navigation", { name: "报告目录" });
  const date = page.getByText(/^检索日期/);
  for (const viewport of [{ width: 375, height: 800 }, page.viewportSize()]) {
    await page.setViewportSize(viewport);
    const navBox = await contents.boundingBox();
    const dateBox = await date.boundingBox();
    assert.ok(navBox.y >= dateBox.y + dateBox.height && navBox.y - dateBox.y - dateBox.height <= 32);
    assert.ok(await contents.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (process.env.REPORT_SCREENSHOTS) await info.screenshot({ path: process.env.REPORT_SCREENSHOTS + "/search-" + viewport.width + ".png" });
    assert.deepEqual(await contents.getByRole("button").allTextContents(), ["检索信息", "对比结果", "提案评估", "结论与建议"]);
  }
  for (let i = 0; i < 4; i++) {
    await contents.getByRole("button").nth(i).click();
    assert.ok(await page.locator("article[aria-label='完整专利检索报告'] > section").nth(i)
      .evaluate(el => el === document.activeElement));
  }
  await page.getByText(/已纳入的温控文献/).first().waitFor();
  assert.equal(await page.getByText(/已排除的电池文献|CN210778873U/).count(), 0);
  await page.getByRole("button", { name: "确认提案评估", exact: true }).click();
  await page.getByRole("button", { name: "复核文献比对", exact: true }).click();
  const category = page.getByRole("combobox", { name: "已排除的电池文献的专利类型" });
  assert.equal(await category.textContent(), "不纳入报告");
  await category.click();
  await page.getByRole("option", { name: "A", exact: true }).click();
  const next = page.getByRole("button", { name: "确认提案评估", exact: true });
  assert.ok(await next.isDisabled());
  const previewStep = page.getByRole("button", { name: "报告预览", exact: true });
  assert.ok(await previewStep.isDisabled());
  await page.getByRole("button", { name: "报告材料", exact: true }).click();
  assert.ok(await next.isDisabled());
  assert.ok(await previewStep.isDisabled(), "修改文献类别后，回到报告材料也不能越过复核");
  await page.getByRole("button", { name: "复核文献比对", exact: true }).click();
  await category.click();
  await page.getByRole("option", { name: "不纳入报告" }).click();
  await next.click();
  await page.getByRole("button", { name: "报告预览", exact: true }).click();
  await field.fill("   ");
  assert.equal(await button.isDisabled(), true);
  const conclusion = "依据本次比对，建议补充水泵转速调节条件。";
  await field.fill(conclusion);
  await button.click();
  await page.getByText("结论保存失败").waitFor();
  assert.deepEqual(exports, []);
  assert.equal(await field.inputValue(), conclusion);

  rejectApproval = false;
  const download = page.waitForEvent("download");
  const poll = page.waitForRequest(req => req.headers()["x-report-poll"] === "1");
  await button.click();
  await poll;
  await verifyPreview();
  const file = await download;
  await verifyPreview();
  await page.getByText(conclusion, { exact: true }).waitFor();
  assert.ok(await button.isVisible());
  assert.deepEqual(approvals.at(-1), { kind: "final-report", decision: "approve", data: { conclusion } });
  assert.deepEqual(exports, ["completed"]);
  assert.equal(file.suggestedFilename(), proposalName + ".docx");
  const xml = new AdmZip(await file.path()).readAsText("word/document.xml");
  assert.ok(xml.includes(conclusion));
  const exported = xml.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');
  for (const text of ["检索信息", "检索式检索", formula, "语义检索", "L1-01", inputs[0].vectorText,
    "L1-03", inputs[2].title, "共同命中 8 篇，去重后共 51 篇"]) assert.ok(exported.includes(text), text);
  assert.doesNotMatch(exported, /L1-02|已删除的特征|交底书原文|已被修改的旧式/);
  assert.match(xml, /已纳入的温控文献/);
  assert.doesNotMatch(xml, /已排除的电池文献|CN210778873U/);
  assert.ok(!xml.includes(state.conclusion));

  await page.reload();
  await verifyPreview();
  await verifySearch();
  assert.equal(downloads.length, 1);
  rejectDownload = true;
  await button.click();
  await page.getByText("报告导出失败").waitFor();
  rejectDownload = false;
  await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.equal(downloads.length, 2);
  assert.equal(approvals.length, 2);
  assert.deepEqual(exports, ["completed", "completed", "completed"]);
});
