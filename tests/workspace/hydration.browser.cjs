const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 在 Next 开发服务上检查首次加载和刷新。React 遇到属性不匹配时可能保留服务端 ID，
// 因此还要用打开后的菜单反查触发按钮，不能只看页面是否正常显示。
test("工作台水合后，新建任务按钮与菜单保持双向关联", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const paths = [
    "/",
    "/qa",
    "/patent-parse",
    "/disclosure",
    "/report",
    "/patent-search",
    "/patent-search-formula",
  ];
  for (const path of paths) {
    await t.test(path, async (t) => {
      const page = await browser.newPage({ baseURL: "http://127.0.0.1:3000" });
      t.after(() => page.close());
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (/hydration|hydrated|server rendered HTML/i.test(message.text())) {
          errors.push(message.text());
        }
      });
      const history = "**/api/agent/conversations?summary=1";
      const emptyList = (route) => route.fulfill({ json: { items: [] } });
      await page.route(history, emptyList);
      await page.route("**/api/agent/disclosures", emptyList);
      const trigger = page.locator('button[aria-label="新建任务"]');
      const menu = page.getByRole("menu");
      for (let attempt = 0; attempt < 3; attempt++) {
        // 历史请求由工作台的 useEffect 发出，此时首屏已经完成水合。
        const [, response] = await Promise.all([
          page.waitForResponse(history),
          attempt === 0 ? page.goto(path) : page.reload(),
        ]);
        assert.equal(response.status(), 200);
        assert.deepEqual(errors, []);
        const id = await trigger.getAttribute("id");
        assert.ok(id);
        assert.ok(
          (await response.text()).includes(`id="${id}"`),
          "首屏 HTML 应包含按钮 ID",
        );
        await trigger.click();
        await menu.waitFor();
        const menuId = await menu.getAttribute("id");
        assert.ok(menuId);
        assert.equal(await menu.getAttribute("aria-labelledby"), id);
        assert.equal(await trigger.getAttribute("aria-controls"), menuId);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        assert.deepEqual(errors, []);
      }
    });
  }
});
