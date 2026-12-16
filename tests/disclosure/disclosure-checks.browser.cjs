const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { initialState, commandSchema } = require("../../src/modules/disclosure/contracts.ts");
const { updatePastedTables } = require("../../src/modules/disclosure/domain/pasted-tables.ts");
const { saveDisclosureWritingStep } = require("../../src/modules/disclosure/domain/writing-flow.ts");

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=",
  "base64",
);
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

test("交底书术语、单图检查和附件提取反馈", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());

  // 每个场景从独立的已保存任务进入，所有接口都只使用内存中的模拟数据。
  async function open(t, step, { setup, command, material, beforeSave } = {}) {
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
    setup?.(state);
    const task = {
      id: randomUUID(), conversationId: randomUUID(), version: 1, state, status: "idle",
      updatedAt: new Date().toISOString(), error: null, pending: null, lastOperationId: null,
    };
    const endpoint = "/api/agent/disclosures/" + task.id;
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      if (path.startsWith(endpoint + "/assets/")) return route.fulfill({ contentType: "image/png", body: png });
      if (path === endpoint + "/upload") {
        const materialJob = await material?.(method, task, request) ?? null;
        return route.fulfill({ json: { materialJob, ...(method === "POST" ? { task } : {}) } });
      }
      if (path === endpoint && method === "POST") {
        const input = request.postDataJSON();
        if (input.action === "save-step") {
          await beforeSave?.(input);
          task.state = saveDisclosureWritingStep(task.state, input);
        }
        else if (command) {
          const error = await command(input, task.state);
          if (error) return route.fulfill({ status: 503, json: { error } });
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

  await t.test("提取新术语、没有新增、服务失败均保留用户刚填写的释义", async t => {
    const actions = [];
    const start = Promise.withResolvers();
    const page = await open(t, 2, {
      setup: state => { state.keywords = [{ term: "液冷回路", definition: "旧释义" }]; },
      command: async (input, state) => {
        actions.push(input.action);
        if (actions.length === 1) {
          await start.promise;
          state.keywords.push({ term: "温度传感器", definition: "" });
        }
        const reply = [
          "新增 1 个术语，请核对并填写释义。",
          "未找到新的技术术语或需要解释的英文缩写，可手动添加。",
          "术语提取未完成，已保留已有术语和释义，请稍后重试。",
        ][actions.length - 1];
        if (!reply) return "术语服务暂不可用，请稍后重试。";
        state.messages.push({ id: randomUUID(), role: "assistant", text: reply });
      },
    });
    const editor = page.getByRole("region", { name: "关键术语释义" });
    const extract = button(editor, "提取术语");
    const meaning = editor.getByLabel("释义 1", { exact: true });
    const updated = "供冷却液循环流动的封闭管路";
    await meaning.fill(updated);
    await extract.click();
    await editor.getByRole("status").filter({ hasText: "正在从技术方案中提取术语" }).waitFor();
    assert.ok(await button(editor, "正在提取…").isDisabled());
    start.resolve();
    await editor.getByRole("status").filter({ hasText: "新增 1 个术语" }).waitFor();
    assert.equal(await editor.getByLabel("术语 2", { exact: true }).inputValue(), "温度传感器");
    assert.equal(await editor.getByLabel("释义 2", { exact: true }).inputValue(), "");
    for (const text of ["未找到新的技术术语", "术语提取未完成"]) {
      await extract.click();
      await editor.getByRole("status").filter({ hasText: text }).waitFor();
      assert.equal(await meaning.inputValue(), updated);
      assert.equal(await editor.getByRole("textbox", { name: /^术语 / }).count(), 2);
    }
    await extract.click();
    await page.getByText("术语服务暂不可用，请稍后重试。").first().waitFor();
    assert.equal(await meaning.inputValue(), updated);
    assert.ok(await extract.isEnabled());
    assert.deepEqual(actions, Array(4).fill("explain-terms"));
  });

  await t.test("方案中粘贴 Word 和 Excel 表格，刷新后保留合并单元格，移除时不改变正文", async t => {
    const actions = [];
    const page = await open(t, 2, { command(input, state) {
      actions.push(input.action);
      updatePastedTables(state, commandSchema.parse(input));
    } });
    const field = page.getByRole("textbox", { name: "方案正文第1部分" });
    const text = (await field.inputValue()) + "转速参数见附表。";
    await field.fill(text);
    const paste = async (plain, html) => {
      const prevented = await field.evaluate((el, { plain, html }) => {
        const data = new DataTransfer();
        data.setData("text/plain", plain);
        if (html) data.setData("text/html", html);
        return !el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, { plain, html });
      assert.ok(prevented);
    };
    await paste("转速参数\n转速\t3200",
      '<table><tr><th colspan="2">转速参数<script>throw Error("外部脚本")</script></th></tr><tr><td>转速</td><td>3200</td></tr></table>');
    const merged = page.locator('td[colspan="2"]').filter({ hasText: "转速参数" });
    await merged.waitFor();
    assert.equal(await merged.innerText(), "转速参数");
    await paste("工况\t温度\r\n常温\t25℃\r\n");
    const second = page.getByRole("cell", { name: "25℃", exact: true });
    await second.waitFor();
    await page.reload();
    await merged.waitFor();
    await second.waitFor();
    assert.equal(await field.inputValue(), text);
    await button(page, "移除表格").first().click();
    await merged.waitFor({ state: "detached" });
    assert.ok(await second.isVisible());
    assert.equal(await field.inputValue(), text);
    assert.deepEqual(actions, ["paste-table", "paste-table", "remove-table"]);
  });

  await t.test("自动保存未返回时撤回文字并粘贴附表，保留最新正文并保护尚未保存的表格", async t => {
    const saving = Promise.withResolvers(), resume = Promise.withResolvers();
    const posting = Promise.withResolvers(), commit = Promise.withResolvers();
    const page = await open(t, 1, {
      beforeSave: async () => {
        saving.resolve();
        await resume.promise;
      },
      command: async (input, state) => {
        posting.resolve(state.sections.techBackground);
        await commit.promise;
        updatePastedTables(state, commandSchema.parse(input));
      },
    });
    const field = page.locator("#section-techBackground");
    const original = await field.inputValue();
    await field.fill(original + "待撤回。");
    await saving.promise;
    await field.fill(original);
    await field.evaluate(el => {
      const data = new DataTransfer();
      data.setData("text/plain", "工况\t流量\n常温\t20 L/min");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    resume.resolve();
    const postedText = await posting.promise;
    const protectedBeforeSave = await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    commit.resolve();
    await page.getByRole("cell", { name: "20 L/min", exact: true }).waitFor();
    assert.equal(postedText, original);
    assert.ok(protectedBeforeSave);
    assert.equal(await field.inputValue(), original);
    assert.ok(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))));
  });

  await t.test("问题、原文及修改建议保留在编辑区，支持折叠并提示过期结果", async t => {
    const page = await open(t, 2, { setup(state) {
      state.sources.push({ id: "manual", label: "用户编辑：technicalSolution", text: state.sections.technicalSolution });
      const message = "方案问题检测：实现细节缺失：没有说明调整转速的条件。　如何修改：请补充温差阈值及调速范围。　相关原文：“根据温差调节循环泵的转速”";
      state.issues = [{ section: "technicalSolution", severity: "warning", message }];
      state.problemDetection = { sections: { ...state.sections, technicalSolution: "旧文稿" }, issues: state.issues };
    } });
    const panel = page.getByRole("region", { name: "方案问题检测" });
    const quote = panel.getByRole("blockquote", { name: "相关原文" });
    await panel.getByText(/技术方案已修改/).waitFor();
    await panel.getByRole("heading", { name: "实现细节缺失" }).waitFor();
    assert.match(await quote.innerText(), /根据温差调节循环泵/);
    await panel.getByText(/请补充温差阈值/).waitFor();
    await panel.locator("summary").click();
    assert.ok(await quote.isHidden());
    await panel.locator("summary").click();
    await page.setViewportSize({ width: 375, height: 780 });
    await quote.waitFor();
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  });

  await t.test("仅重试超时的图片，其他附图的检测结果保持不变", async t => {
    const failedId = randomUUID();
    const calls = [];
    const retry = Promise.withResolvers();
    const page = await open(t, 2, {
      setup: state => {
        state.images = ["原理图", "循环泵结构图"].map((caption, index) => {
          const status = index === 0 ? "passed" : "failed";
          const reason = index === 0 ? "原理图与描述一致。" : "图片检测超时，原图已保留，请稍后重试。";
          return {
            id: index === 0 ? randomUUID() : failedId, name: caption + ".png", caption,
            textOffset: state.sections.technicalSolution.length, detection: status, reason,
            review: { status, summary: reason, detectedLabels: [], issues: [] },
          };
        });
      },
      command: async (input, state) => {
        calls.push([input.action, input.imageId]);
        await retry.promise;
        const image = state.images.find(item => item.id === input.imageId);
        if (!image) return "没有找到指定图片";
        image.detection = "passed";
        image.reason = "结构图格式符合要求。";
        image.review = { status: "passed", summary: "循环泵位置与正文一致。", detectedLabels: [], issues: [] };
      },
    });
    const figure = name => page.locator("figure").filter({ has: page.getByRole("img", { name, exact: true }) });
    const first = figure("原理图");
    const second = figure("循环泵结构图");
    await second.getByText(/图片检测超时/).waitFor();
    await button(second, "重试此图").click();
    await second.getByText(/正在检测图片/).waitFor();
    assert.equal(await first.getByRole("status").innerText(), "图片检测通过");
    retry.resolve();
    await second.getByText("循环泵位置与正文一致。").waitFor();
    assert.equal(await second.getByRole("status").innerText(), "图片检测通过");
    assert.equal(await second.getByText(/图片检测超时/).count(), 0);
    assert.ok(await first.getByText("原理图与描述一致。").isVisible());
    assert.deepEqual(calls, [["check-images", failedId]]);
  });

  await t.test("技术背景通过上传图片打开图片选择器", async t => {
    const page = await open(t, 1);
    const chooser = page.waitForEvent("filechooser");
    await button(page, "上传图片").click();
    assert.equal(await (await chooser).element().getAttribute("accept"), ".png,.jpg,.jpeg");
  });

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
