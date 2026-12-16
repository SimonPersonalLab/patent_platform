const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("通用问答根据工作区宽度调整，正文与输入框对齐，长表格不撑开页面", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  const conversation = { id: "layout", title: "散热方式比较", type: "qa" };
  const messages = [
    { id: "q", role: "user", content: "请比较两种方式" },
    { id: "a", role: "assistant", content: [
      "以下为比较结果。", "", "| 方式 | 结构 | 温度 | 压力 | 流速 | 成本 |",
      "| --- | --- | --- | --- | --- | --- |", "| 风冷 | 风机 | 25℃ | 低 | 快 | 低 |",
      "", "技术参数".repeat(350),
    ].join("\n") },
  ];
  await page.route("**/api/**", route => route.fulfill({
    json: route.request().url().endsWith("/conversations/layout") ? { conversation, messages } : { items: [conversation] },
  }));
  await page.goto("/qa?conversationId=layout");
  await page.locator("[data-answer-body] table").waitFor();
  const measure = async width => {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(expected => innerWidth === expected, width);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const bounds = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      const answer = document.querySelector("[data-answer-body]");
      return {
        answer: rect("[data-answer-body]"),
        input: rect(".studio-composer-surface"),
        area: rect("[data-chat-workspace]"),
        overflow: answer.scrollWidth - answer.clientWidth,
      };
    });
    const { answer, input, area, overflow } = bounds;
    t.diagnostic(`${width}px 可用区域 ${area.left}–${area.right}，正文 ${answer.left}–${answer.right}，输入框 ${input.left}–${input.right}`);
    // 桌面滚动条最多占 4px，底部输入区不参与纵向滚动。
    assert.ok(Math.abs(answer.left - input.left) <= 4 && Math.abs(answer.right - input.right) <= 4,
      `${width}px 下正文与输入框未对齐`);
    assert.ok(answer.left >= area.left + 16 && answer.right <= area.right - 16);
    assert.ok(overflow <= 1, `${width}px 下表格或正文溢出`);
    return answer.width;
  };
  await measure(320);
  await measure(390);
  await measure(768);
  const laptop = await measure(1280);
  assert.ok(laptop > 768);
  await page.getByRole("button", { name: "收起菜单" }).click();
  assert.ok(await measure(1280) > laptop);
  await page.getByRole("button", { name: "展开菜单" }).click();
  const desktop = await measure(1920);
  assert.ok(desktop > laptop && desktop <= 1100);
  assert.equal(await measure(2560), desktop);
});
