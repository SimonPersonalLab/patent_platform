const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { initialState } = require("../../src/modules/disclosure/contracts.ts");
const { saveDisclosureWritingStep } = require("../../src/modules/disclosure/domain/writing-flow.ts");

const button = (scope, name) => scope.getByRole("button", { name, exact: true });

test("交底书附件提取范围与编辑锁定", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());

  // 每个场景从独立的已保存任务进入，所有接口都只使用内存中的模拟数据。
  async function open(t, step, { material } = {}) {
    const page = await browser.newPage({
      baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    t.after(async () => {
      await page.close();
      assert.deepEqual(errors, []);
    });
    const state = initialState();
    state.writingStep = step;
    Object.assign(state.sections, {
      inventionName: "液冷控制系统", contactPerson: "测试人员", applicationType: "发明",
      technicalField: "热管理", techBackground: "进出口温度差影响冷却效率。",
      technicalSolution: "温度传感器监测液冷回路的进出口温度，控制器根据温差调节循环泵的转速。",
    });
    const task = {
      id: randomUUID(), conversationId: randomUUID(), version: 1, state, status: "idle",
      updatedAt: new Date().toISOString(), error: null, pending: null, lastOperationId: null,
    };
    const endpoint = "/api/agent/disclosures/" + task.id;
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      if (path === endpoint + "/upload") {
        const materialJob = await material?.(method, task, request) ?? null;
        return route.fulfill({ json: { materialJob, ...(method === "POST" ? { task } : {}) } });
      }
      if (path === endpoint && method === "POST") {
        const input = request.postDataJSON();
        if (input.action === "save-step") {
          task.state = saveDisclosureWritingStep(task.state, input);
        } else errors.push(input.action);
        task.version++;
      }
      if (path === endpoint) return route.fulfill({ json: { task } });
      if (method !== "GET") errors.push(method + " " + path);
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto("/disclosure?id=" + task.id);
    return page;
  }

  await t.test("上传材料先选范围，只锁定勾选项，上传和提取期间的其他编辑均保留", async t => {
    const posted = Promise.withResolvers();
    const release = Promise.withResolvers();
    let pending = false;
    let finished = false;
    const progress = { phase: "extract", targets: ["inventionName", "applicationType"] };
    const page = await open(t, 0, {
      material: async (method, task, request) => {
        if (method === "POST") {
          const form = await new Request(request.url(), {
            method, headers: request.headers(), body: request.postDataBuffer(),
          }).formData();
          posted.resolve(form.getAll("targets"));
          await release.promise;
          pending = true;
          return { status: "pending", progress };
        }
        if (!pending) return null;
        if (!finished) return { status: "running", progress };
        task.state.sections.inventionName = "更新的发明名称";
        task.state.sections.applicationType = "实用新型";
        task.version++;
        return { status: "done", progress };
      },
    });
    const dialog = page.getByRole("dialog", { name: "上传材料" });
    const box = name => dialog.getByRole("checkbox", { name, exact: true });
    const upload = button(page, "上传材料");
    const name = page.locator("#basic-inventionName");
    const contact = page.locator("#basic-contactPerson");
    await name.waitFor();
    await upload.click();
    assert.equal(await box("发明名称").isChecked(), false);
    assert.equal(await box("有益效果").isChecked(), true);
    assert.equal(await button(dialog, "开始提取").isDisabled(), true);
    await button(dialog, "取消").click();
    await dialog.waitFor({state:"hidden"});
    assert.equal(await name.isEnabled(), true);
    await upload.click();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "技术材料.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("模拟文档"),
    });
    await button(dialog, "全选").click();
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 9);
    await button(dialog, "清空").click();
    assert.equal(await button(dialog, "开始提取").isDisabled(), true);
    await box("发明名称").click();
    await box("申请类型").click();
    await dialog.getByText(/将覆盖发明名称、申请类型/).waitFor();
    await page.setViewportSize({width:375,height:812});
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await button(dialog, "开始提取").click();
    assert.deepEqual(await posted.promise, progress.targets);
    assert.ok(await name.isDisabled());
    assert.ok(await page.getByRole("radio",{name:"实用新型"}).isDisabled());
    await contact.fill("上传期间填写");
    release.resolve();
    await page.getByText(/正在提取发明名称、申请类型/).waitFor();
    assert.equal(await name.inputValue(), "液冷控制系统");
    assert.equal(await contact.inputValue(), "上传期间填写");
    assert.ok(await name.isDisabled());
    await contact.fill("提取期间填写");
    finished = true;
    await page.getByText(/附件提取已完成/).waitFor();
    assert.ok(await name.isEnabled());
    assert.equal(await name.inputValue(), "更新的发明名称");
    assert.equal(await contact.inputValue(), "提取期间填写");
    assert.ok(await page.getByRole("radio",{name:"实用新型"}).isChecked());
    assert.ok(await page.getByRole("radio",{name:"实用新型"}).isEnabled());
  });

  await t.test("重新打开草稿仍锁定正在提取的字段，失败后可编辑，重试前保存最新文字", async t => {
    let status = "running";
    let savedName;
    const progress = { phase: "extract", targets: ["inventionName"], operationId: randomUUID() };
    const page = await open(t, 0, {
      material: (method, task) => {
        if (method === "PATCH") {
          savedName = task.state.sections.inventionName;
          status = "running";
        }
        return { status, progress, error: status === "failed" ? "文档读取失败。" : null };
      },
    });
    const name = page.locator("#basic-inventionName");
    await page.getByText(/正在提取发明名称/).waitFor();
    assert.ok(await name.isDisabled());
    await page.reload();
    await page.getByText(/正在提取发明名称/).waitFor();
    assert.ok(await name.isDisabled());
    assert.ok(await page.locator("#basic-technicalField").isEnabled());
    assert.equal(await button(page, "取消提取").count(), 0);
    status = "failed";
    const retry = button(page, "重试所选内容");
    await retry.waitFor();
    assert.ok(await name.isEnabled());
    assert.equal(await name.inputValue(), "液冷控制系统");
    await name.fill("重试前手填的名称");
    await retry.click();
    await page.getByText(/正在提取发明名称/).waitFor();
    assert.equal(savedName, "重试前手填的名称");
    assert.ok(await name.isDisabled());
    status = "done";
    await page.getByText(/附件提取已完成/).waitFor();
    assert.ok(await name.isEnabled());
    assert.equal(await name.inputValue(), "重试前手填的名称");
  });

  await t.test("基本信息导入附件只展示进度，失败后可重试，完成后移除重试入口", async t => {
    let retries = 0;
    let scans = 0;
    const page = await open(t, 0, {
      material: method => {
        if (method === "PATCH") {
          retries++;
          return { status: "pending" };
        }
        if (retries) return { status: "done" };
        if (!scans++) return { status: "running", progress: { phase: "scan", completed: 1, total: 3, operationId: randomUUID() } };
        return { status: "failed", error: "扫描页识别超时。" };
      },
    });
    const retry = button(page, "重试后续提取");
    await page.getByText(/正在识别扫描页和图表（1\/3页）/).waitFor();
    assert.equal(await button(page, "取消提取").count(), 0);
    assert.equal(await retry.count(), 0);
    await page.getByText(/附件提取未完成。扫描页识别超时/).waitFor();
    await retry.click();
    await page.getByText(/附件提取已完成/).waitFor();
    assert.equal(retries, 1);
    assert.equal(await page.getByRole("button", { name: /重新提取|重试后续提取/ }).count(), 0);
    assert.equal(await page.locator("#basic-inventionName").inputValue(), "液冷控制系统");
  });
});
