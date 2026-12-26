const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { workspaceDraftSchema } = require("../../src/modules/report/domain/workspace-draft.ts");
const { applyClassificationReview } = require("../../src/modules/report/server/classification-review.ts");

test("方案归属待核对时确认特征，分方案改类型，重新打开草稿和预览仍一致", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    viewport: { width: 1360, height: 890 },
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const features = ["温度传感器检测电池模组温差", "根据冷却液流量调整水泵转速"];
  const rows = [{
    patent: { id: "D1", title: "电池冷却控制装置", docNumber: "CN212485369U", kind: "U" },
    classification: {
      category: "REVIEW_REQUIRED", riskFlags: ["SCHEME_SCOPE_UNRESOLVED"], conclusion: "方案归属待核对",
      featureMappings: features.map((targetFeature, index) => ({ targetFeature, referenceDisclosure: "权利要求" + (index + 1),
        assessment: index ? "未披露" : "已披露" })),
    },
  }];
  let report = { id: "review", conversationId: "history", workflowRunId: "run", currentStage: "classification-review",
    status: "awaiting_approval", state: { directReport: true, disclosure: { inventionName: "电池温差控制", technicalSolution: features.join("。") },
      classifications: rows, selectedPatentIds: ["D1"], agentTargetClassifications: { method: "ABC", evidenceOnly: true, outputs: [],
        pendingParts: [{ id: "P1", reason: "需核对两种控制方式的归属", featureIds: ["F1", "F2"] }] } },
    pendingApproval: { kind: "classification-review", data: rows } };
  let draft, revision = 0;
  await page.route("**/api/agent/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/reports")) return route.fulfill({ json: { report, workspace: {
      revision, draft, roles: { report: report.id }, tasks: [],
    } } });
    if (path.endsWith("/workspace")) {
      const parsed = workspaceDraftSchema.safeParse(req.postDataJSON().draft);
      if (!parsed.success) errors.push(parsed.error.issues);
      else draft = parsed.data;
      return route.fulfill({ json: { revision: ++revision } });
    }
    if (path.endsWith("/resume")) {
      const input = req.postDataJSON();
      assert.equal(input.kind, "classification-review");
      assert.deepEqual(input.data.classifications, []);
      const state = applyClassificationReview(report.state, input.data);
      state.evaluationConfirmation = { proposalName: "电池温差控制", isUsedOnProduct: true, isStandardEssentialPatent: false };
      state.evaluation = { usageProspect: "高", authorizationProspect: "低", proposalGrade: "C" };
      state.conclusion = "已按两套方案分别复核。";
      report = { ...report, currentStage: "final-report", state, pendingApproval: { kind: "final-report", data: state } };
      return route.fulfill({ json: { report } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const select = page.getByRole("combobox", { name: "电池冷却控制装置的专利类型" });
  const saveImage = name => process.env.REPORT_SCREENSHOTS && page.screenshot({ path: process.env.REPORT_SCREENSHOTS + "/" + name + ".png" });
  await page.goto("/report?conversationId=history");
  await button("人工确认方案").waitFor();
  assert.equal(await select.count(), 0);
  await button("为电池冷却控制装置确认方案").click();
  assert.ok(await button("确认方案").isDisabled());
  await button("取消").click();
  assert.equal(await select.count(), 0);
  for (const [index, label, category] of [[0, "温差检测方案", "X"], [1, "转速控制方案", "A"]]) {
    await button(index ? "添加评价方案" : "人工确认方案").click();
    await page.getByLabel("方案名称").fill(label);
    await page.getByRole("checkbox", { name: features[index] }).check();
    if (!index) await saveImage("confirm");
    await button("确认方案").click();
    await select.nth(index).click();
    await page.getByRole("option", { name: category, exact: true }).click();
    assert.equal((await select.nth(index).innerText()).trim(), category);
  }
  assert.equal(await select.count(), 2);
  assert.equal(await page.getByText("查看逐项证据", { exact: true }).count(), 2);
  await saveImage("review");
  for (let i = 0; i < 100 && draft?.report.targetEdits.length !== 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(errors, []);
  assert.equal(draft.report.manualScopes.length, 2);
  await page.reload();
  await select.nth(1).waitFor();
  assert.deepEqual((await select.allInnerTexts()).map(s => s.trim()), ["X", "A"]);
  await button("确认比对，评估提案").click();
  await page.locator("#final-report-conclusion").waitFor();
  const comparisons = page.getByRole("row");
  for (const [label, category] of [["温差检测方案", "X"], ["转速控制方案", "A"]]) {
    const row = comparisons.filter({ hasText: label });
    assert.equal((await row.getByRole("cell").first().innerText()).trim(), category);
  }
  await saveImage("preview");
  await page.getByRole("button", { name: /复核文献比对/ }).click();
  await select.nth(1).waitFor();
  assert.deepEqual((await select.allInnerTexts()).map(s => s.trim()), ["X", "A"]);
  assert.equal(await button("撤销方案").count(), 0);
  assert.deepEqual(errors, []);
});

test("窄屏可滚动确认长特征列表、撤销、改用手填方案并选择不纳入报告", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10000);
  const rows = [{
    patent: { id: "M1", title: "控温设备", docNumber: "CN212485369U", kind: "U" },
    classification: { category: "REVIEW_REQUIRED", riskFlags: ["SCHEME_SCOPE_UNRESOLVED"], conclusion: "需确认方案",
      featureMappings: Array.from({ length: 28 }, (_, i) =>
        ({ targetFeature: "区域温度传感器 " + (i + 1), referenceDisclosure: "全文证据", assessment: "已披露" })) },
  }];
  const report = { id: "mobile", conversationId: "history", workflowRunId: "run", currentStage: "classification-review",
    status: "awaiting_approval", state: { directReport: true, disclosure: { technicalSolution: "传感器检测多个区域的温度信号。" },
      classifications: rows, agentTargetClassifications: { method: "ABC", evidenceOnly: true, outputs: [], pendingParts: [] } },
    pendingApproval: { kind: "classification-review", data: rows } };
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/agent/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/reports")) return route.fulfill({ json: { report } });
    if (path.endsWith("/workspace")) return route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } });
    return route.fulfill({ json: { items: [] } });
  });
  const tap = name => page.getByRole("button", { name, exact: true }).tap();
  const type = page.getByRole("combobox", { name: "控温设备的专利类型" });
  await page.goto("/report?conversationId=history");
  await tap("为控温设备确认方案");
  const choice = page.getByRole("checkbox", { name: "区域温度传感器 28" });
  await choice.check();
  const dialog = await page.getByRole("dialog").boundingBox();
  assert.ok(dialog.x >= 0 && dialog.y >= 0 && dialog.x + dialog.width <= 390 && dialog.y + dialog.height <= 720);
  if (process.env.REPORT_SCREENSHOTS) await page.screenshot({ path: process.env.REPORT_SCREENSHOTS + "/mobile.png" });
  await tap("确认方案");
  await type.waitFor();
  await tap("撤销方案");
  assert.equal(await type.count(), 0);
  await tap("人工确认方案");
  await tap("带入待比对方案");
  assert.equal(await page.getByLabel("方案内容").inputValue(), report.state.disclosure.technicalSolution);
  await page.getByLabel("方案内容").fill("按权利要求二中的区域温度特征评价。");
  await tap("确认方案");
  await type.tap();
  await page.getByRole("option", { name: "不纳入报告" }).tap();
  assert.equal((await type.innerText()).trim(), "不纳入报告");
  assert.deepEqual(errors, []);
});
