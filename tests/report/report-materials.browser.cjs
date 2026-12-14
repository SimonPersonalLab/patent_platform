const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

test("文献添加、文件校验、编辑工具和提醒", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
    viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  page.setDefaultTimeout(8000);
  const button = name => page.getByRole("button", { name, exact: true });
  const notice = message => page.locator("[data-sonner-toast]").filter({ hasText: message });
  const close = async message => {
    await notice(message).getByLabel("关闭提醒").click();
    await notice(message).waitFor({ state: "detached" });
  };
  const lookup = [], uploads = [];
  const number = "CN210576040U";
  const pdf = "CN210778873U-动力电池储能装置及新能源汽车.pdf";
  await page.route("**/api/agent/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/materials/lookup")) {
      lookup.push(route.request().postDataJSON().numbers);
      return route.fulfill({ json: { publications: [{ title: "具有内置电池检测电路的蓄电池盖", docNumber: "210576040", kind: "U" }] } });
    }
    if (path.endsWith("/materials")) {
      uploads.push(path);
      return route.fulfill({ json: { reference: { id: "pdf", fileName: pdf, title: "动力电池储能装置及新能源汽车", docNumber: "CN210778873U" } } });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/report");
  await page.getByRole("tab", { name: "生成报告" }).click();
  const target = page.locator("#report-target-solution");
  const input = page.locator("#report-numbers");
  const list = page.getByRole("list", { name: "已添加的对比文献" });
  const solution = "在电池上盖开有沉口的蓄电池检测电路板槽，槽内有供插入电路板的槽道。";
  await target.fill(solution + number);
  await target.evaluate((el, i) => el.setSelectionRange(i, el.value.length), solution.length);
  await button("复制文本").click();
  await notice("已复制").waitFor();
  await input.fill("CN1");
  await input.selectText();
  await button("粘贴文本").click();
  await page.waitForFunction(n => document.querySelector("#report-numbers").value === n, number);
  await button("撤销编辑").click();
  assert.equal(await input.inputValue(), "CN1");
  assert.equal(await target.inputValue(), solution + number);
  await button("添加公开号").click();
  const invalid = notice("格式有误");
  await invalid.hover();
  await notice("已复制").waitFor({ state: "detached" });
  assert.ok(await invalid.isVisible(), "悬停错误提醒时，先前的成功提示仍会自动消失");
  await close("格式有误");
  assert.deepEqual(lookup, []);
  await target.fill(solution);
  await page.evaluate(() => navigator.clipboard.writeText("x".repeat(501)));
  await input.focus();
  await button("粘贴文本").click();
  const warning = notice("粘贴后超过");
  await warning.waitFor();
  await warning.waitFor({ state: "detached", timeout: 3100 });
  assert.equal(await input.inputValue(), "CN1");
  await input.fill(number.toLowerCase());
  await button("添加公开号").click();
  await list.getByText(number).waitFor();
  assert.equal(await input.inputValue(), "");
  assert.ok(await button("生成检索报告").isEnabled());
  await input.fill(number);
  await input.press("Control+Enter");
  await close("请勿重复添加");
  assert.deepEqual(lookup, [[number]]);
  await button("清空公开号").click();
  await button("上传对比文献").click();
  const file = page.getByLabel("选择对比文献文件");
  const choose = (name, body) => file.setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(body) });
  await choose("损坏.pdf", "这不是 PDF 文件");
  await close("文件内容与扩展名不符");
  await choose("空.pdf", "");
  await close("文件为空");
  assert.equal(uploads.length, 0);
  await choose(pdf, "%PDF-1.4");
  await list.getByText("CN210778873U").waitFor();
  assert.equal(uploads.length, 1);
  assert.equal(await list.getByRole("listitem").count(), 2);
  assert.equal(await page.getByRole("tab", { name: "生成报告", exact: true }).innerText(), "生成报告");
  assert.equal(await notice(/已添加.*篇/).count(), 0);
  await list.getByText("动力电池储能装置及新能源汽车", { exact: true }).waitFor();
  await page.setViewportSize({ width: 375, height: 800 });
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("移除 " + pdf).click();
  await button("移除 " + number).click();
  assert.equal(await list.count(), 0);
  assert.ok(await button("生成检索报告").isDisabled());
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "readText", { value: () => Promise.reject(new Error("denied")) });
  });
  await target.focus();
  await button("粘贴文本").click();
  await close("无法读取剪贴板");
  assert.equal(await target.inputValue(), solution);
  assert.deepEqual(errors, []);
});
