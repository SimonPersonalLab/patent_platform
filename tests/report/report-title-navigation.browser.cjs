const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { workspaceDraftSchema } = require("../../src/modules/report/domain/workspace-draft.ts");

const titles = ["报告材料", "复核文献比对", "确认提案评估", "报告预览"];
const state = {
  disclosure: { technicalSolution: "温度传感器安装在电池模组两端，控制器按温差调整冷却流量。" },
  strategy: { topic: "电池冷却", keywords: ["温度传感器"], ipcCodes: [] },
  generatedFormula: '"温度传感器" AND "冷却流量"', searchResult: { items: [], total: 0 },
  classifications: [], evaluationConfirmation: {
    proposalName: "电池模组冷却装置", isUsedOnProduct: true, isStandardEssentialPatent: false,
  },
  evaluation: { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" },
  conclusion: "建议补充传感器与控制器之间的连接关系。",
};

async function setup(t, options = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    viewport: { width: 1440, height: 780 }, reducedMotion: "reduce", ...options,
  });
  page.setDefaultTimeout(8000);
  const issues = [];
  const workspace = { revision: 0 };
  page.on("pageerror", error => issues.push(error.message));
  page.on("download", () => issues.push("切换步骤触发了下载"));
  await page.route("**/api/agent/**", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith("/reports/workspace")) {
      const { revision, draft } = req.postDataJSON();
      const parsed = workspaceDraftSchema.safeParse(draft);
      if (!parsed.success || revision !== workspace.revision) {
        issues.push(parsed.error?.issues || "版本不匹配");
        return route.fulfill({ status: 409, json: { error: "保存失败" } });
      }
      workspace.draft = parsed.data;
      return route.fulfill({ json: { revision: ++workspace.revision } });
    }
    if (req.method() !== "GET") issues.push(url.pathname);
    if (url.pathname.endsWith("/reports")) {
      const id = url.searchParams.get("conversationId");
      return route.fulfill({ json: { workspace, report: {
        id, conversationId: id, workflowRunId: id, status: "completed", currentStage: "completed", state,
      } } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  const nav = page.getByRole("navigation", { name: "当前功能步骤" });
  const panel = page.locator("#report-tool-panel");
  const tab = name => page.getByRole("tab", { name }).click();
  const heading = name => page.getByRole("heading", { level: 2, name, exact: true });
  const step = name => nav.getByRole("button", { name, exact: true });
  return { page, nav, panel, tab, heading, step, issues, workspace };
}

async function verifySteps(page, labels, selected) {
  const nav = page.getByRole("navigation", { name: "当前功能步骤" });
  const tabs = page.getByRole("tablist", { name: "检索与报告工具" });
  const heading = page.getByRole("heading", { level: 2, name: new RegExp("^" + selected) });
  await heading.waitFor();
  assert.equal(await nav.count(), 1);
  assert.deepEqual(await nav.getByRole("button").evaluateAll(nodes =>
    nodes.map(button => button.getAttribute("aria-label"))), labels);
  const current = nav.locator('[aria-current="step"]');
  assert.equal(await current.getAttribute("aria-label"), selected);
  assert.equal(await current.locator("span").first().innerText(), String(labels.indexOf(selected) + 1));
  const [bar, steps, title] = await Promise.all([tabs, nav, heading].map(el => el.boundingBox()));
  assert.ok(bar.y + bar.height <= steps.y && steps.y + steps.height <= title.y);
  assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth && el.querySelectorAll("button").length > 0 &&
    [...el.querySelectorAll("button")].every(b => b.getBoundingClientRect().width >= 44 &&
      b.getBoundingClientRect().height >= 44 && b.innerText.trim().length > 1)));
  assert.equal(await page.getByRole("navigation", { name: "当前功能翻页" }).count(), 0);
  assert.equal(await page.getByRole("button", { name: /^(上一页|下一页)，/ }).count(), 0);
}

test("报告四页的标题与说明同样式且在卡片外，下载后的预览为最后一页", async t => {
  const { page, heading, step, issues, workspace } = await setup(t);
  await page.goto("/report?conversationId=completed");
  let headerStyle;
  const verify = async index => {
    await heading(titles[index]).waitFor();
    await verifySteps(page, titles, titles[index]);
    assert.equal(await page.getByRole("button", { name: /^保留|^返回提案评估$/ }).count(), 0);
    const style = await heading(titles[index]).evaluate(h => {
      const header = h.closest("header");
      const description = header.querySelector("p");
      const typography = el => {
        const css = getComputedStyle(el);
        return [css.fontSize, css.fontWeight, css.lineHeight, css.letterSpacing, css.color, el.getBoundingClientRect().x];
      };
      if (header.closest('[data-slot="card"]') || !description.textContent.trim()) return null;
      return [typography(h), typography(description), description.getBoundingClientRect().top - h.getBoundingClientRect().bottom];
    });
    assert.ok(style);
    headerStyle ??= style;
    assert.deepEqual(style, headerStyle);
    assert.equal(await page.getByRole("tab", { selected: true }).innerText(), "生成报告");
  };
  await verify(3);
  assert.equal(await page.locator("#final-report-conclusion").count(), 0);
  assert.ok(await page.getByText(state.conclusion).isVisible());
  for (let i = 2; i >= 0; i--) {
    await step(titles[i]).click();
    await verify(i);
    if (i === 2) await page.locator("#report-proposal-name").fill("待确认的新名称");
  }
  for (let i = 1; i <= 2; i++) {
    await step(titles[i]).click();
    await verify(i);
  }
  assert.equal(await page.locator("#report-proposal-name").inputValue(), "待确认的新名称");
  await step("报告材料").click();
  await verify(0);
  const saved = page.waitForResponse(r => r.url().endsWith("/workspace") && r.request().postDataJSON().draft.report.view === "preview");
  await step("报告预览").click();
  await verify(3);
  await saved;
  assert.equal(workspace.draft.report.view, "preview");
  await page.reload();
  await verify(3);
  // 旧版数据库记录和浏览器中的旧草稿均应回到预览。
  const legacy = await setup(t);
  legacy.workspace.draft = structuredClone(workspace.draft);
  legacy.workspace.draft.report.view = "completed";
  assert.equal(workspaceDraftSchema.parse(legacy.workspace.draft).report.view, "preview");
  await legacy.page.goto("/report?conversationId=completed");
  await legacy.heading("报告预览").waitFor();
  await verifySteps(legacy.page, titles, "报告预览");
  await legacy.step("报告材料").click();
  await verifySteps(legacy.page, titles, "报告材料");
  assert.deepEqual(legacy.issues, []);
  assert.deepEqual(issues, []);
});

test("两个双步骤功能独立导航，键盘可以切换，原文与检索条件保留", async t => {
  const { page, panel, step, tab, heading, issues } = await setup(t);
  const formula = ["技术方案", "检索式"];
  const search = ["专利检索", "专利检索结果"];
  await page.goto("/report?conversationId=two");
  await heading(titles[3]).waitFor();
  await tab("生成检索式");
  await page.getByLabel("技术方案文本").fill("新的原文草稿");
  await verifySteps(page, formula, "技术方案");
  await panel.focus();
  await page.keyboard.press("Tab");
  assert.ok(await step("技术方案").evaluate(el => el.matches(":focus-visible")));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await verifySteps(page, formula, "检索式");
  await step("技术方案").click();
  assert.equal(await page.getByLabel("技术方案文本").inputValue(), "新的原文草稿");
  await tab("专利检索");
  await page.locator("#manual-query").fill("修改后的条件");
  await step("专利检索结果").click();
  await page.getByText("本次没有检索到可选专利").waitFor();
  await verifySteps(page, search, "专利检索结果");
  await step("专利检索").click();
  assert.equal(await page.locator("#manual-query").inputValue(), "修改后的条件");
  for (const width of [1240, 900, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await verifySteps(page, search, "专利检索");
    await tab("生成检索式");
    await verifySteps(page, formula, "技术方案");
    await tab("生成报告");
    await verifySteps(page, titles, "报告预览");
    await tab("专利检索");
  }
  assert.deepEqual(issues, []);
});

test("未解锁的步骤提示前置操作，不能提交或打开空页", async t => {
  const { page, nav, tab, issues } = await setup(t);
  await page.goto("/report");
  for (const [name, labels] of [
    ["生成检索式", ["技术方案", "检索式"]],
    ["专利检索", ["专利检索", "专利检索结果"]],
    ["生成报告", titles],
  ]) {
    await tab(name);
    await verifySteps(page, labels, labels[0]);
    for (const action of (await nav.getByRole("button").all()).slice(1)) {
      assert.ok(await action.isDisabled());
      await action.hover();
      const hint = await action.getAttribute("aria-description");
      assert.match(hint, /^请先/);
      await page.getByRole("tooltip", { name: hint }).waitFor();
      await action.click({ force: true });
      assert.equal(await nav.locator('[aria-current="step"]').getAttribute("aria-label"), labels[0]);
    }
  }
  assert.deepEqual(issues, []);
});

test("触摸屏可跳到非相邻的已解锁步骤，滚动后导航不遮挡正文", async t => {
  const { page, nav, step, issues } = await setup(t, {
    viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true,
  });
  await page.goto("/report?conversationId=touch");
  await verifySteps(page, titles, "报告预览");
  const scroll = page.locator("[data-report-scroll]");
  await scroll.evaluate(el => el.scrollTop = el.scrollHeight);
  assert.ok(await nav.evaluate(el => el.getBoundingClientRect().top >= 0));
  await step("报告材料").tap();
  await verifySteps(page, titles, "报告材料");
  assert.equal(await scroll.evaluate(el => el.scrollTop), 0);
  await step("报告预览").tap();
  await verifySteps(page, titles, "报告预览");
  assert.deepEqual(issues, []);
});
