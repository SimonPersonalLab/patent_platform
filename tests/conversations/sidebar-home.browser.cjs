const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("侧栏仅首页图标可返回首页，展开和移动端位于搜索左侧，恢复历史时保持当前页面", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  const conversation = { id: "reading", type: "qa", title: "冷却方案" };
  const ready = Promise.withResolvers();
  await page.route("**/api/**", async route => {
    if (route.request().url().endsWith("/conversations/reading")) {
      await ready.promise;
      return route.fulfill({ json: {
        conversation,
        messages: [{ id: "question", role: "user", content: "如何比较散热方案？" }],
      } });
    }
    return route.fulfill({ json: { items: [conversation] } });
  });
  const link = page.getByRole("link", { name: "返回首页", exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const waitForHome = () => page.waitForURL(url => url.pathname === "/" && !url.search);
  const history = "/qa?conversationId=reading";
  const message = page.getByText("如何比较散热方案？", { exact: true });
  const loading = page.waitForRequest("**/conversations/reading");
  await page.goto(history);
  await loading;
  await link.waitFor();
  await button("收起菜单").click();
  await link.click();
  await page.getByText(/当前任务正在处理.*返回首页/).first().waitFor();
  assert.ok(page.url().endsWith(history));
  ready.resolve();
  await message.waitFor();
  await link.press("Enter");
  await waitForHome();

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(history);
    await message.waitFor();
    if (width < 768) await button("打开菜单").click();
    const brand = page.getByText("专利助手", { exact: true }).filter({ visible: true });
    await brand.click();
    assert.ok(page.url().endsWith(history));
    assert.equal(await brand.evaluate(el => !!el.closest("a, button, [role=link]")), false);
    assert.equal(await link.innerText(), "");
    assert.equal(await link.locator("svg").count(), 1);
    assert.equal(await page.getByText("返回首页", { exact: true }).count(), 0);
    const label = await brand.boundingBox();
    const home = await link.boundingBox();
    const search = await button("搜索历史记录").boundingBox();
    assert.ok(label.x + label.width <= home.x);
    assert.ok(home.x + home.width <= search.x);
    assert.equal(home.y, search.y);
    await link.click();
    await waitForHome();
    await page.getByRole("heading", { name: "专利知识问答" }).waitFor();
  }
});
