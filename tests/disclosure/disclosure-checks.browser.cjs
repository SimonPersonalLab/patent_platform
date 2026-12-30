const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
require("../helpers/register.cjs");
const { initialState, commandSchema } = require("../../src/modules/disclosure/contracts.ts");
const { applyModelResult } = require("../../src/modules/disclosure/domain/quality.ts");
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
          const error = await command(input, task.state, task);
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

  await t.test("AI 提取自动填入可编辑的释义，手动新增留空，重复提取和失败不覆盖编辑", async t => {
    const actions = [];
    const start = Promise.withResolvers();
    const explanation = "检测液冷回路进出口温度的器件。";
    const page = await open(t, 2, {
      setup: state => { state.keywords = [{ term: "液冷回路", definition: "旧释义" }]; },
      command: async (input, state) => {
        actions.push(input.action);
        if (actions.length === 1) {
          await start.promise;
          state.keywords.push({ term: "温度传感器", definition: explanation });
        }
        const reply = [
          "新增 1 个术语，已填入参考释义，请核对。",
          "未找到新的技术术语或需要解释的英文缩写，可手动添加。",
          "术语提取未完成，已保留已有术语和释义，请稍后重试。",
        ][actions.length - 1];
        if (!reply) return "术语服务暂不可用，请稍后重试。";
        state.messages.push({ id: randomUUID(), role: "assistant", text: reply });
      },
    });
    await page.getByRole("button", { name: /^关键术语/ }).click();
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
    const generated = editor.getByLabel("释义 2", { exact: true });
    assert.equal(await generated.inputValue(), explanation);
    await generated.fill("检测进出口温度的传感器");
    await button(editor, "添加").click();
    await editor.getByLabel("术语 3", { exact: true }).fill("循环泵");
    const manual = editor.getByLabel("释义 3", { exact: true });
    assert.equal(await manual.inputValue(), "");
    for (const text of ["未找到新的技术术语", "术语提取未完成"]) {
      await extract.click();
      await editor.getByRole("status").filter({ hasText: text }).waitFor();
      assert.equal(await meaning.inputValue(), updated);
      assert.equal(await generated.inputValue(), "检测进出口温度的传感器");
      assert.equal(await manual.inputValue(), "");
      assert.equal(await editor.getByRole("textbox", { name: /^术语 / }).count(), 3);
    }
    await extract.click();
    await page.getByText("术语服务暂不可用，请稍后重试。").first().waitFor();
    assert.equal(await meaning.inputValue(), updated);
    assert.ok(await extract.isEnabled());
    assert.deepEqual(actions, Array(4).fill("explain-terms"));
  });

  await t.test("术语和释义分区编辑，添加、回车和删除后焦点定位正确，窄屏可读", async t => {
    const page = await open(t, 2, { setup(state) {
      state.keywords = [
        { term: "液冷回路", definition: "供冷却液循环流动的封闭管路，用于带走电池组产生的热量。" },
        { term: "温差阈值", definition: "控制器调整循环泵转速时所依据的进出口温度差设定值。" },
        { term: "NTC 热敏电阻", definition: "阻值随温度升高而降低的电阻元件，用于测量冷却液温度。" },
      ];
    } });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.getByRole("button", { name: /^关键术语/ }).click();
    const editor = page.getByRole("region", { name: "关键术语释义" });
    const field = name => editor.getByLabel(name, { exact: true });
    const focused = locator => locator.evaluate(node => document.activeElement === node);
    await field("术语 1").waitFor();
    if (process.env.TERM_EDITOR_PREVIEW) {
      await page.getByRole("complementary", { name: "方案辅助工具" })
        .screenshot({ path: process.env.TERM_EDITOR_PREVIEW + "/desktop.png" });
    }
    await field("术语 1").press("Tab");
    assert.ok(await focused(field("释义 1")));
    await button(editor, "添加").click();
    await field("术语 4").waitFor();
    await page.waitForFunction(() => document.activeElement.getAttribute("aria-label") === "术语 4");
    await field("术语 4").fill("循环泵");
    await page.keyboard.press("Enter");
    assert.ok(await focused(field("释义 4")));
    await page.keyboard.type("A");
    await page.keyboard.press("Enter");
    await page.keyboard.type("B");
    assert.equal(await field("释义 4").inputValue(), "A\nB");
    await page.getByText("已自动保存", { exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: /^关键术语/ }).click();
    assert.equal(await field("术语 4").inputValue(), "循环泵");
    assert.equal(await field("释义 4").inputValue(), "A\nB");
    await button(editor, "删除术语 4").click();
    await page.waitForFunction(() => document.activeElement.getAttribute("aria-label") === "术语 3");
    await page.setViewportSize({ width: 375, height: 812 });
    const drawer = page.getByRole("dialog", { name: "方案辅助工具" });
    await drawer.waitFor();
    await field("释义 3").waitFor();
    if (process.env.TERM_EDITOR_PREVIEW) await drawer.screenshot({ path: process.env.TERM_EDITOR_PREVIEW + "/mobile.png" });
    await field("术语 1").fill("超长技术术语".repeat(35));
    await field("释义 1").fill("冷却回路\n".repeat(120));
    assert.ok(await editor.evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.ok(await field("术语 1").evaluate(node => node.scrollWidth <= node.clientWidth));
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
    await page.getByRole("button", { name: /^图表/ }).click();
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

  await t.test("材料中的短句直接显示原文和自动评估，查看追问不触发润色，编辑后不沿用旧评估", async t => {
    const text = "挡片嵌入止动槽内，阻止滑杆回退。";
    const page = await open(t, 2, {
      setup(state) {
        state.sources = [{ id: "upload", label: "止动结构.docx", text: "核心技术方案\n" + text }];
        state.technicalSolutionQuotes = [{ sourceId: "upload", quote: text }];
        state.sections.technicalSolution = text;
        state.chapterReview = { text, tableIds: [], result: {
          completeness: { level: "partial", reason: "已说明止动原理。", missingItems: ["止动槽位于哪个部件？"] },
        }};
      },
    });
    const field = page.locator("#solution-editor");
    assert.equal(await field.inputValue(), text);
    await button(page, "查看方案补充建议").click();
    const review = page.getByRole("region", { name: "方案完整度" });
    await review.getByText("止动槽位于哪个部件？").waitFor();
    assert.equal(await field.inputValue(), text);
    await field.fill(text + "止动槽开设于滑杆上。");
    await review.waitFor({ state: "hidden" });
  });

  await t.test("短方案允许润色，检测失败可重试，空泛和过期的评估不会展示为有效建议", async t => {
    let requests = 0;
    const text = "棘爪啮合。然后，卷筒止转。";
    const page = await open(t, 2, {
      setup(state) {
        state.sections.technicalSolution = text;
        state.sources.push({ id: "manual", label: "用户编辑：technicalSolution", text });
      },
      command(input, state, task) {
        assert.equal(input.action, "optimize-solution");
        requests++;
        const output = {
          facts: [], questions: [], issues: [], reply: "已完成",
          patches: [{ section: "technicalSolution", content: text.replace("然后", "随后"), reason: "校对" }],
        };
        if (requests === 2) {
          output.issues.push({ section: "technicalSolution", severity: "warning", message: "问题检测工具暂未完成，模型服务暂时不可用（HTTP 500）。" });
        } else {
          output.solutionCompleteness = {
            level: requests === 1 ? "partial" : "vague", reason: "请核对止转机构的啮合关系。",
            missingItems: ["棘爪与哪个部件啮合？"],
          };
        }
        task.state = applyModelResult(state, output, input);
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    const field = page.locator("#solution-editor");
    const run = button(page, "问题检测与优化");
    const review = page.getByRole("region", { name: "方案完整度" });
    await field.fill("！！！");
    await run.click();
    await page.getByText(/请填写技术方案正文/).waitFor();
    assert.equal(requests, 0);
    await field.fill(text);
    await run.click();
    await review.getByText("部分完整").waitFor();
    await review.getByText("棘爪与哪个部件啮合？").waitFor();
    await button(page, "查看语言优化建议").waitFor();
    assert.equal(await field.inputValue(), text);
    await run.click();
    await page.getByText("本次完整度暂未评估").waitFor();
    assert.equal(await review.count(), 0);
    assert.ok(await button(page, "查看语言优化建议").isVisible());
    await button(page, "重新检测与优化").click();
    await review.getByText("需补充具体做法").waitFor();
    assert.equal(await button(page, "查看语言优化建议").count(), 0);
    assert.equal(await field.inputValue(), text);
    await field.fill(text + "棘爪与棘轮啮合。");
    await page.getByText(/技术方案已修改/).waitFor();
    assert.equal(await review.count(), 0);
    assert.equal(requests, 3);
  });

  await t.test("进入方案页、提取术语和编辑保存不覆盖上次检测，主动复检成功后才替换", async t => {
    const actions = [];
    const issue = message => ({ section: "technicalSolution", severity: "warning", message });
    const page = await open(t, 1, {
      setup(state) {
        state.sections.technicalSolution = "提升效率";
        state.sections.beneficialEffects = "降低循环泵能耗。";
        state.sections.protectionPoints = "循环泵的调速方式。";
        state.sources.push({ id: "manual", label: "用户编辑：technicalSolution", text: state.sections.technicalSolution });
        state.problemDetection = { sections: { ...state.sections }, issues: [issue("方案问题检测：上次发现缺少调速条件")] };
        state.issues = [issue("核心技术方案较空泛，请补充具体实现步骤或连接关系。")];
      },
      command(input, state, task) {
        actions.push(input.action);
        const output = { facts: [], questions: [], patches: [], issues: [], reply: "已完成" };
        if (input.action === "explain-terms") {
          output.keywords = [{ term: "效率", definition: "输出量与输入量的比值。" }];
          output.reply = "已填入参考释义，请核对。";
        } else if (input.action === "check") {
          output.reply = "章节逻辑核查完成，请查看提示。";
          output.issues = [issue("章节逻辑核查：请核对循环泵名称。")];
        } else if (input.action === "optimize-solution") {
          assert.equal(input.solutionScope, "text");
          output.issues = actions.filter(action => action === "optimize-solution").length === 1
            ? [issue("问题检测工具暂未完成：请稍后重试。")]
            : [issue("方案问题检测：本次发现未说明控制范围")];
        }
        task.state = applyModelResult(state, output, input);
      },
    });
    await button(page, "下一步").click();
    await page.getByRole("button", { name: /^检测结果/ }).click();
    const panel = page.getByRole("region", { name: "方案问题检测" });
    const old = panel.getByText("上次发现缺少调速条件");
    await old.waitFor();
    assert.deepEqual(actions, []);
    assert.equal(await page.getByText(/核心技术方案较空泛/).count(), 0);
    await page.getByRole("tab", { name: /^术语/ }).click();
    await button(page, "提取术语").click();
    await page.getByText("已填入参考释义，请核对。").waitFor();
    await page.getByRole("tab", { name: /^问题/ }).click();
    assert.ok(await old.isVisible());
    assert.equal(await page.getByText(/核心技术方案较空泛/).count(), 0);
    await page.locator("#solution-editor").fill("温度传感器测得温度，控制器根据温差调节循环泵的转速。");
    await panel.getByText(/技术方案已修改/).waitFor();
    await page.getByRole("tab", { name: /^术语/ }).click();
    await button(page, "提取术语").click();
    await page.getByText("已填入参考释义，请核对。").waitFor();
    await page.getByRole("tab", { name: /^问题/ }).click();
    assert.ok(await old.isVisible());
    await button(page, "问题检测与优化").click();
    await page.getByText(/问题检测工具暂未完成/).waitFor();
    assert.ok(await old.isVisible());
    await button(page, "问题检测与优化").click();
    await panel.getByText("本次发现未说明控制范围").waitFor();
    assert.equal(await old.count(), 0);
    assert.equal(await panel.getByText(/技术方案已修改/).count(), 0);
    const footer = page.locator("[data-disclosure-stage-action]");
    await button(footer, "下一步").click();
    await button(footer, "生成文档").click();
    await page.getByText("章节逻辑核查：请核对循环泵名称。").waitFor();
    await button(footer, "上一步").click();
    await button(footer, "生成文档").waitFor();
    await button(footer, "上一步").click();
    await panel.getByText("本次发现未说明控制范围").waitFor();
    assert.equal(await panel.getByText(/章节逻辑核查/).count(), 0);
    assert.deepEqual(actions, ["explain-terms", "explain-terms", "optimize-solution", "optimize-solution", "check"]);
  });

  await t.test("问题、原文及修改建议保留在编辑区，支持折叠并提示过期结果", async t => {
    const page = await open(t, 2, { setup(state) {
      state.sources.push({ id: "manual", label: "用户编辑：technicalSolution", text: state.sections.technicalSolution });
      const message = "方案问题检测：实现细节缺失：没有说明调整转速的条件。　如何修改：请补充温差阈值及调速范围。　相关原文：“根据温差调节循环泵的转速”";
      state.issues = [{ section: "technicalSolution", severity: "warning", message }];
      state.problemDetection = { sections: { ...state.sections, technicalSolution: "旧文稿" }, issues: state.issues };
    } });
    await page.getByRole("button", { name: /^检测结果/ }).click();
    const panel = page.getByRole("region", { name: "方案问题检测" });
    const quote = panel.getByRole("blockquote", { name: "相关原文" });
    await panel.getByText(/技术方案已修改/).waitFor();
    await panel.getByRole("heading", { name: "实现细节缺失" }).waitFor();
    assert.match(await quote.innerText(), /根据温差调节循环泵/);
    await panel.getByText(/请补充温差阈值/).waitFor();
    await button(panel, "定位原文").click();
    assert.equal(await page.locator("#solution-editor").evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), "根据温差调节循环泵的转速");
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
    await second.getByText("图片检测通过").waitFor();
    await second.getByText("检测详情").click();
    await second.getByText("循环泵位置与正文一致。").waitFor();
    await first.getByText("检测详情").click();
    assert.equal(await second.getByRole("status").innerText(), "图片检测通过");
    assert.equal(await second.getByText(/图片检测超时/).count(), 0);
    assert.ok(await first.getByText("原理图与描述一致。").isVisible());
    assert.deepEqual(calls, [["check-images", failedId]]);
  });

  await t.test("截图表格取消不写入，核对并修正后保留图和表", async t => {
    const calls = [];
    const page = await open(t,2,{
      setup: state => state.images.push({id:randomUUID(),name:"table.png",caption:"效率对照表",detection:"pending",reason:""}),
      command: async (input,state) => {
        calls.push(input);
        updatePastedTables(state,commandSchema.parse(input));
      },
    });
    await page.route("**/assets/*/table",route=>route.fulfill({json:{
      rows:[["对象","效率"],["样品组","81%"]].map(row=>row.map(text=>({text,rowSpan:1,columnSpan:1}))),
      qualification:"预测数据",
    }}));
    await page.getByText("图片操作", { exact: true }).click();
    await button(page,"识别为表格").click();
    const dialog=page.getByRole("dialog",{name:"核对图片中的表格"});
    await dialog.getByRole("table").waitFor();
    await button(dialog,"取消").click();
    assert.equal(calls.length,0);
    await button(page,"识别为表格").click();
    await dialog.getByLabel("第2行第2个单元格").fill("83%");
    await button(dialog,"已核对，添加表格").click();
    await dialog.waitFor({state:"hidden"});
    await page.getByRole("cell",{name:"83%"}).waitFor();
    assert.equal(calls.length,1);
    assert.equal(calls[0].tableQualification,"预测数据");
    assert.equal(calls[0].action,"paste-table");
    assert.ok(await page.getByRole("img",{name:"效率对照表",exact:true}).isVisible());
  });

  await t.test("综合优化显示已完成、正在检测和等待的图片", async t => {
    const gate=Promise.withResolvers();
    const page = await open(t,2,{
      setup: state => state.images = ["主泵","阀体","管路"].map(caption=>({id:randomUUID(),name:caption+".png",caption,detection:"pending",reason:""})),
      command: async (input,state,task) => {
        assert.equal(input.action,"optimize-solution");
        assert.equal(input.solutionScope,"all");
        task.status="running";
        const [one,two]=state.images;
        task.pending={...input,imageProgress:{[one.id]:"done",[two.id]:"running"}};
        Object.assign(one,{detection:"passed",reason:"主泵的图文已核对。",review:{status:"passed",summary:"通过",issues:[],detectedLabels:[]}});
        await gate.promise;
        task.status="idle";task.pending=null;
      }
    });
    await button(page, "更多操作").click();
    await page.getByRole("menuitem", { name: "综合检查" }).click();
    try {
      await page.getByText("附图已处理 1 / 3 张").waitFor();
      await page.locator("figure").first().getByText("检测详情").click();
      await page.getByText("主泵的图文已核对。").waitFor();
      assert.equal(await page.getByText("等待检测",{exact:true}).count(),1);
      assert.equal(await page.getByText(/正在检测图片/).count(),1);
    } finally { gate.resolve(); }
    await page.getByText("附图已处理 1 / 3 张").waitFor({state:"hidden"});
  });

  await t.test("背景初稿先预览并可忽略，参考资料和专利检索入口独立", async t => {
    const actions = [];
    const page = await open(t, 1, {
      setup(state) { state.sections.techBackground = ""; },
      command(input, state) {
        actions.push(input.action);
        assert.equal(input.section, "techBackground");
        if (input.action === "revise") {
          assert.match(input.message, /泵速/);
          state.suggestions = [{ section: input.section, content: "现有系统的泵速难以实时调整。", reason: "测试" }];
        } else if (input.action === "dismiss-suggestion") state.suggestions = [];
      },
    });
    await button(page, "AI 生成初稿").click();
    await page.getByLabel("生成方向").fill("说明泵速的问题");
    await button(page, "开始生成").click();
    await page.getByText("现有系统的泵速难以实时调整。", { exact: true }).first().waitFor();
    assert.equal(await page.locator("#section-techBackground").inputValue(), "");
    await button(page, "忽略建议").click();
    await button(page, "忽略建议").waitFor({ state: "hidden" });
    await button(page, "参考资料").click();
    await page.getByText(/材料来源（/).waitFor();
    await page.keyboard.press("Escape");
    await button(page, "更多操作").click();
    await page.getByRole("menuitem", { name: "相关专利检索" }).click();
    await page.getByRole("dialog", { name: "相关专利检索" }).waitFor();
    assert.deepEqual(actions, ["revise", "dismiss-suggestion"]);
  });

  await t.test("专业短句可生成两章，评估出错可重试，部分完整时提醒核对，空泛时返回方案补充", async t => {
    const calls = [];
    const page = await open(t, 3, {
      setup(state) {
        state.sections.technicalSolution = "棘爪与棘轮啮合，限制卷筒反转。";
        state.sections.beneficialEffects = "防止卷筒反转。";
        state.sources.push({ id: "user", label: "用户编辑：technicalSolution", text: state.sections.technicalSolution });
      },
      command(input, state, task) {
        calls.push(input.action);
        const chapterReview = [
          { error: "核心技术方案完整度评估未完成，HTTP 503。请重试。" },
          { completeness: { level: "partial", reason: "已知啮合关系。", missingItems: ["棘爪如何复位？"] } },
          { completeness: { level: "vague", reason: "只有目的。", missingItems: ["具体采用何种止转机构？"] } },
        ][calls.length - 1];
        task.state = applyModelResult(state, {
          reply: "本次测试", facts: [], questions: [], issues: [], chapterReview,
          patches: calls.length === 2 ? [{ section: "beneficialEffects", content: "限制卷筒的反向转动。", reason: "测试" }] : [],
        }, input);
      },
    });
    await button(page, "一键生成两章").click();
    await page.getByText(/完整度评估未完成.*503/).waitFor();
    await button(page, "重试评估并生成").click();
    await page.getByText(/生成依据可能不充分.*棘爪如何复位/).waitFor();
    await button(page, "确认并替换原文").waitFor();
    await button(page, "AI 优化").click();
    await page.getByText(/具体采用何种止转机构/).waitFor();
    assert.equal(await page.locator("#section-beneficialEffects").inputValue(), "防止卷筒反转。");
    assert.deepEqual(calls, ["generate-benefits", "generate-benefits", "revise"]);
    await button(page, "返回技术方案").click();
    await page.locator("#solution-editor").waitFor();
  });

  await t.test("两个页签保留各自原文，生成两章建议后分别采用和忽略，手机可查看方案", async t => {
    const actions = [];
    const page = await open(t, 3, {
      setup(state) {
        state.sections.beneficialEffects = "原有节能效果。";
        state.sections.protectionPoints = "原有保护点。";
        state.sources.push({ id: "user", label: "用户编辑：technicalSolution", text: state.sections.technicalSolution });
      },
      command(input, state, task) {
        actions.push(input.action);
        if (input.action === "generate-benefits") {
          task.state = applyModelResult(state, {
            reply: "建议已生成", facts: [], questions: [], issues: [],
            chapterReview: { completeness: { level: "complete", reason: "已说明温差与流量关系。", missingItems: [] } },
            patches: [
              { section: "beneficialEffects", content: "减少泵的能量损耗。", reason: "测试" },
              { section: "protectionPoints", content: "循环泵与控制器的配合方式。", reason: "测试" },
            ],
          }, input);
        } else {
          if (input.action === "accept")
            state.sections[input.section] = state.suggestions.find(item => item.section === input.section).content;
          state.suggestions = state.suggestions.filter(item => item.section !== input.section);
        }
      },
    });
    const effects = page.getByRole("tab", { name: /^有益效果/ });
    const points = page.getByRole("tab", { name: /^技术关键点/ });
    await button(page, "一键生成两章").click();
    await button(page, "确认并替换原文").waitFor();
    assert.equal(await page.locator("#section-beneficialEffects").inputValue(), "原有节能效果。");
    await points.click();
    assert.equal(await page.locator("#section-protectionPoints").inputValue(), "原有保护点。");
    await button(page, "忽略建议").click();
    await button(page, "忽略建议").waitFor({ state: "hidden" });
    await effects.click();
    await button(page, "确认并替换原文").click();
    await button(page, "确认并替换原文").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#section-beneficialEffects").inputValue(), "减少泵的能量损耗。");
    await page.setViewportSize({ width: 375, height: 780 });
    await points.click();
    assert.equal(await page.locator("#section-protectionPoints").inputValue(), "原有保护点。");
    assert.ok(await page.locator("[data-disclosure-content]").evaluate(el => el.scrollWidth <= el.clientWidth));
    await button(page, "查看技术方案").click();
    await page.getByRole("dialog", { name: "技术方案" }).getByText(/温度传感器监测液冷回路/).waitFor();
    assert.deepEqual(actions, ["generate-benefits", "dismiss-suggestion", "accept"]);
  });

  await t.test("附图后可直接续写并保存插入位置，窄屏可切换术语和检测面板", async t => {
    const page = await open(t, 2, { setup(state) {
      state.images.push({ id: randomUUID(), name: "流程.png", caption: "流程示意", reason: "", detection: "pending" });
    } });
    await page.setViewportSize({ width: 375, height: 780 });
    await page.locator("#solution-editor-1").fill("图后的说明。");
    await page.getByText("已自动保存", { exact: true }).waitFor();
    await page.reload();
    assert.equal(await page.locator("#solution-editor-1").inputValue(), "图后的说明。");
    await page.getByRole("button", { name: /^关键术语/ }).click();
    const drawer = page.getByRole("dialog", { name: "方案辅助工具" });
    await button(drawer, "提取术语").waitFor();
    await drawer.getByRole("tab", { name: /^问题/ }).click();
    await drawer.getByText(/检查当前正文/).waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert.equal(await page.locator("#solution-editor-1").inputValue(), "图后的说明。");
  });

  await t.test("技术背景通过上传图片打开图片选择器", async t => {
    const page = await open(t, 1);
    const chooser = page.waitForEvent("filechooser");
    await button(page, "上传图片").click();
    assert.equal(await (await chooser).element().getAttribute("accept"), ".png,.jpg,.jpeg");
  });

  await t.test("上传材料虚线框的空白处可选文件，支持拖放更换与键盘操作", async t => {
    const page = await open(t, 0);
    await button(page, "上传材料").click();
    const dialog = page.getByRole("dialog", { name: "上传材料" });
    const area = button(dialog, "选择文件");
    const chooser = page.waitForEvent("filechooser");
    await area.click({ position: { x: 12, y: 12 } });
    await (await chooser).setFiles({ name: "原材料.pdf", mimeType: "application/pdf", buffer: Buffer.from("模拟文档") });
    const replace = button(dialog, "更换文件");
    await replace.getByText("原材料.pdf").waitFor();
    const drop = async names => {
      const dataTransfer = await page.evaluateHandle(names => {
        const data = new DataTransfer();
        names.forEach(name => data.items.add(new File(["内容"], name)));
        return data;
      }, names);
      await replace.dispatchEvent("dragover", { dataTransfer });
      await replace.getByText("松开即可选择文件").waitFor();
      await replace.dispatchEvent("drop", { dataTransfer });
      await dataTransfer.dispose();
    };
    await drop(["一.pdf", "二.pdf"]);
    assert.match(await dialog.getByRole("alert").innerText(), /一次选择一个文件/);
    await drop(["资料.txt"]);
    assert.match(await dialog.getByRole("alert").innerText(), /PDF/);
    assert.match(await replace.innerText(), /原材料.pdf/);
    await drop(["附图.PNG"]);
    await replace.getByText("附图.PNG").waitFor();
    assert.equal(await dialog.getByRole("alert").count(), 0);
    assert.ok(await button(dialog, "添加图片").isEnabled());
    const keyboard = page.waitForEvent("filechooser");
    await replace.press("Enter");
    await (await keyboard).setFiles({ name: "新材料.doc", mimeType: "application/msword", buffer: Buffer.from("模拟文档") });
    await replace.getByText("新材料.doc").waitFor();
    assert.ok(await button(dialog, "开始提取").isEnabled());
    await button(dialog, "取消").click();
    await dialog.waitFor({ state: "hidden" });
    await button(page, "上传材料").click();
    await area.waitFor();
    assert.ok(await button(dialog, "开始提取").isDisabled());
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
