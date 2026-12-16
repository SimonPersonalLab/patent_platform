const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 在本机开发服务中检查真实表单，拦截解析和历史接口，不创建任务或保存文件。
test("专利解析输入、上传与任务切换", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    baseURL: process.env.PATENT_TEST_BASE_URL || "http://localhost:3000",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (/hydration|hydrated|server rendered HTML/i.test(message.text())) errors.push(message.text());
  });
  const history = "**/api/agent/conversations?summary=1";
  const empty = route => route.fulfill({ json: { items: [] } });
  await page.route(history, empty);
  await page.route("**/api/agent/disclosures", empty);
  const requests = [];
  const jobRequests = [];
  const result = {
    analyses: [{
      fileName: "CN224582269U",
      result: {
        inventionName: "密封装置", applicationType: "实用新型", technicalField: "密封",
        technicalProblem: "漏水", technicalSolution: "设置密封圈", technicalEffect: "防水", customFocus: "重点分析密封结构",
      },
      meta: { inputTextLength: 120, analyzedTextLength: 120, truncated: false, includedSections: [] },
    }],
  };
  let job = {
    id: "analysis-test", conversationId: "demo", status: "running", stage: "正在解析",
    completed: 0, total: 1, items: [{ name: "CN224582269U", stage: "解析中" }], data: { analyses: [] },
  };
  await page.route("**/api/patent/parse/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/jobs/analysis-test")) {
      jobRequests.push(request);
      if (request.method() === "POST") {
        const { action } = request.postDataJSON();
        if (action === "retry") job = { ...job, status: "queued", stage: "等待继续处理" };
      } else if (job.status === "queued") {
        job = { ...job, status: "completed", completed: 1, data: result };
      }
      return route.fulfill({ json: { job } });
    }
    requests.push(request);
    if (path.endsWith("/numbers")) return route.fulfill({ status: 202, json: { success: true, job } });
    return route.fulfill({ status: 422, json: { error: "测试文献内容不足" } });
  });
  await Promise.all([page.waitForResponse(history), page.goto("/patent-parse")]);
  const workspace = page.locator("[data-inline-analysis]");
  const form = workspace.getByRole("form", { name: "专利解析" });
  const button = name => workspace.getByRole("button", { name, exact: true });
  const back = workspace.getByRole("button", { name: /^返回对话/ });
  const nav = workspace.getByRole("navigation", { name: "专利解析步骤" });
  const documents = nav.getByRole("button", { name: "专利文献" });
  const results = nav.getByRole("button", { name: "解析结果" });
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(expected => innerWidth === expected, width);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  };
  const verifySteps = async selected => {
    assert.equal(await back.innerText(), "返回对话");
    assert.equal(await button("返回问答").count(), 0);
    assert.equal(await nav.getByRole("button").count(), 2);
    assert.equal(await nav.locator('[aria-current="step"]').getAttribute("aria-label"), selected);
    assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth));
    const [action, steps, content] = await Promise.all([back, nav, workspace.getByRole("main")].map(el => el.boundingBox()));
    const top = await workspace.locator(".studio-header").boundingBox();
    assert.ok(steps.y - top.y - top.height <= 65, "返回对话所在行最多显示两行文字");
    assert.ok(action.y + action.height <= steps.y && steps.y + steps.height <= content.y);
    assert.ok(Math.abs(steps.x + steps.width - action.x - action.width) <= 32);
  };
  const input = form.getByLabel("专利公开号", {exact:true});
  const focus = form.getByLabel("解析和对比要求（选填）");
  const start = button("开始解析");
  const numbers = "CN224582269U，cn224582269u";

  await t.test("返回对话位于导航上方，没有解析结果时不能切换到空白页", async () => {
    await verifySteps("专利文献");
    assert.ok(await results.isDisabled());
    await results.hover();
    await page.getByRole("tooltip", { name: /解析完成后/ }).waitFor();
    await results.click({ force: true });
    await verifySteps("专利文献");
    assert.equal(requests.length, 0);
  });

  await t.test("不同宽度的表单均能完整显示，空输入和无效公开号不能提交", async () => {
    assert.equal(await workspace.locator(".studio-composer, .studio-composer-surface").count(), 0);
    assert.equal(await button("发送").count(), 0);
    assert.ok(await start.isDisabled());
    assert.ok(await button("清空").isDisabled());
    assert.equal(await form.getByRole("textbox").count(), 2);
    assert.equal(await focus.getAttribute("maxlength"), "2000");
    await focus.fill("重点分析密封结构");
    assert.ok(await start.isDisabled());
    for (const width of [320, 375, 390, 640, 768, 1440]) {
      await resize(width, 810);
      const upper = await input.boundingBox();
      const lower = await focus.boundingBox();
      await verifySteps("专利文献");
      assert.ok(upper.y + upper.height < lower.y);
      for (const source of ["输入公开号", "上传文件"]) {
        await button(source).click();
        await focus.focus();
        assert.equal(await page.getByRole("group", { name: "文本编辑工具" }).count(), 0);
        const clear = await button("清空").boundingBox();
        const submit = await start.boundingBox();
        const requirements = await focus.boundingBox();
        assert.ok(clear.y >= requirements.y + requirements.height, "清空位于要求下方 " + width);
        assert.ok(clear.x + clear.width <= submit.x && clear.y === submit.y, "底部操作同行 " + width);
        assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth), "表单溢出 " + width);
        assert.equal(await focus.inputValue(), "重点分析密封结构");
        if (source === "上传文件") {
          assert.equal(await input.count(), 0);
          assert.ok((await button("选择文件").boundingBox()).y < requirements.y);
          assert.ok(Math.abs(lower.y - requirements.y) <= 1, `切换来源时要求框保持原位 ${width} px，切换前 ${lower.y}，切换后 ${requirements.y}`);
        }
      }
      await button("输入公开号").click();
    }
    await input.fill("重点对比密封结构");
    await input.blur();
    await form.getByRole("alert").waitFor();
    assert.ok(await start.isDisabled());
    await input.fill(Array.from({length:11}, (_,i) => "CN" + (224582269+i) + "U").join(" "));
    assert.match(await form.getByRole("alert").innerText(), /最多解析 10/);
    assert.ok(await start.isDisabled());
    await input.fill("CN224582269U 重点分析密封结构");
    await input.blur();
    assert.match(await form.getByRole("alert").innerText(), /填写在下方/);
    assert.ok(await start.isDisabled());
    await input.fill("CN12");
    await button("清空").click();
    assert.equal(await input.inputValue(), "");
    assert.equal(await focus.inputValue(), "");
    await input.fill(numbers);
    assert.ok(await start.isEnabled());
    await focus.fill("重点分析密封结构");
    assert.ok(await form.getByText("1 / 10 个公开号").isVisible());
  });

  await t.test("拖放、追加和移除文件，切换来源共用要求，提交失败保留输入", async () => {
    await button("上传文件").click();
    assert.ok(await start.isDisabled());
    assert.equal(await focus.inputValue(), "重点分析密封结构");
    const drop = form.getByText("将专利文献或图片拖到这里");
    await drop.evaluate(el => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["doc"], "文献.pdf", { type: "application/pdf" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
    });
    await button("移除 文献.pdf").waitFor();
    const files = form.locator('input[type="file"]');
    const image = { name: "图.png", mimeType: "image/png", buffer: Buffer.from("png") };
    await files.setInputFiles(image);
    await files.setInputFiles({ name: "文献二.pdf", mimeType: "application/pdf", buffer: Buffer.from("pdf") });
    await page.getByText(/多份文献请使用 DOCX 内嵌附图/).waitFor();
    assert.equal(await form.getByRole("listitem").count(), 2);
    await focus.fill("对比材料");
    await button("输入公开号").click();
    assert.equal(await input.inputValue(), numbers);
    assert.equal(await focus.inputValue(), "对比材料");
    await button("上传文件").click();
    assert.equal(await focus.inputValue(), "对比材料");
    await button("移除 图.png").click();
    assert.equal(await form.getByRole("listitem").count(), 1);
    await button("清空").click();
    assert.equal(await focus.inputValue(), "");
    assert.ok(await start.isDisabled());
    await files.setInputFiles(image);
    await focus.fill("  识别密封圈  ");
    await start.click();
    await page.getByText("测试文献内容不足", {exact:true}).waitFor();
    const request = requests[0];
    assert.ok(request.url().endsWith("/api/patent/parse/files"));
    assert.equal(request.headers()["x-patent-background"], "true");
    const body = await new Request(request.url(), {
      method: "POST", headers: request.headers(), body: request.postDataBuffer(),
    }).formData();
    assert.deepEqual(body.getAll("files").map(file => file.name), ["图.png"]);
    assert.equal(body.get("customFocus"), "识别密封圈");
    assert.equal(await focus.inputValue(), "  识别密封圈  ");
    assert.ok(await button("移除 图.png").isVisible());
    assert.ok(await start.isEnabled());
  });

  await t.test("公开号解析中只显示进度，中断后可继续，从新建任务开始空白解析", async () => {
    await button("输入公开号").click();
    assert.equal(await input.inputValue(), numbers);
    assert.equal(await focus.inputValue(), "  识别密封圈  ");
    await focus.fill("重点分析密封结构");
    await start.click();
    const progress = workspace.getByRole("region", { name: "解析任务进度" });
    await progress.waitFor();
    assert.ok(await results.isDisabled());
    assert.ok(await back.isEnabled());
    assert.equal(requests.length, 2);
    assert.ok(requests[1].url().endsWith("/api/patent/parse/numbers"));
    assert.equal(requests[1].headers()["x-patent-background"], "true");
    assert.deepEqual(requests[1].postDataJSON(), { numbers: ["CN224582269U"], customFocus: "重点分析密封结构" });
    assert.ok(await button("上传文件").isDisabled());
    assert.equal(await progress.getByRole("button").count(), 0);
    assert.equal(await workspace.getByText(/解析明细|取消解析|查看已完成结果/).count(), 0);
    job = { ...job, status: "timed_out", stage: "本轮已超过5分钟" };
    await progress.getByRole("status", { name: /本轮已超过/ }).waitFor();
    assert.equal(await workspace.locator('[data-loading="true"]').count(), 0);
    await button("继续未完成阶段").click();
    await workspace.getByRole("heading", { name: "密封装置" }).waitFor();
    assert.deepEqual(jobRequests.filter(req => req.method() === "POST").map(req => req.postDataJSON()), [{ action: "retry" }]);
    await verifySteps("解析结果");
    assert.ok(await form.isHidden());
    await documents.click();
    await verifySteps("专利文献");
    assert.equal(await input.inputValue(), numbers);
    assert.equal(await focus.inputValue(), "重点分析密封结构");
    await button("上传文件").click();
    assert.ok(await button("移除 图.png").isVisible());
    await results.focus();
    await page.keyboard.press("Enter");
    await verifySteps("解析结果");
    assert.equal(requests.length, 2);
    assert.equal(await button("新建解析").count(), 0);
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await page.getByRole("menuitem", { name: "专利解析" }).click();
    await input.waitFor();
    assert.ok(await results.isDisabled());
    assert.equal(await input.inputValue(), "");
    await button("上传文件").click();
    assert.equal(await focus.inputValue(), "");
    assert.equal(await form.getByRole("listitem").count(), 0);
    assert.ok(await start.isDisabled());
    await back.click();
    const question = page.getByLabel("专利问题", {exact:true});
    await question.fill("保留未发送的对话内容");
    await page.getByRole("button", { name: "新建任务", exact: true }).click();
    await page.getByRole("menuitem", { name: "专利解析" }).click();
    await input.waitFor();
    assert.equal(await input.inputValue(), "");
    await back.click();
    assert.equal(await question.inputValue(), "保留未发送的对话内容");
  });

  await t.test("只有任务编号的历史记录可以找回已存结果，不重新提交材料", async () => {
    job = { ...job, status: "completed", completed: 1, data: result };
    await page.route("**/api/agent/conversations/demo", route => route.fulfill({
      json: { conversation: { id: "demo", type: "analysis" }, searchResults: { analysisJobId: job.id } },
    }));
    await page.goto("/patent-parse?conversationId=demo");
    await workspace.getByRole("heading", { name: "密封装置" }).waitFor();
    for (const width of [320, 390, 768, 1440]) {
      await resize(width, 800);
      await verifySteps("解析结果");
    }
    await documents.click();
    assert.equal(await input.inputValue(), "CN224582269U");
    assert.equal(await focus.inputValue(), "重点分析密封结构");
    await results.click();
    await back.click();
    await page.getByLabel("专利问题", {exact:true}).waitFor();
    assert.equal(requests.length, 2);
    assert.deepEqual(errors, []);
  });

  await t.test("侧栏历史同时有结果和任务编号时只读已保存结果，不请求任务或提交解析", async () => {
    const before = jobRequests.length;
    const saved = { id: "saved", type: "analysis", title: "四篇密封专利", status: "completed" };
    await page.route(history, route => route.fulfill({ json: { items: [saved] } }));
    const pending = Promise.withResolvers();
    const data = {
      analysisJobId: job.id,
      analyses: Array.from({ length: 4 }, (_, i) => ({ ...result.analyses[0], fileName: "CN22458226" + i + "U" })),
      summary: {
        overview: "历史研判结论", commonTechnicalProblems: [], commonTechnicalSolutions: [],
        technicalEffects: [], differences: [], searchFocus: [],
      },
    };
    await page.route("**/api/agent/conversations/saved", async route => {
      await pending.promise;
      return route.fulfill({ json: { conversation: saved, searchResults: data } });
    });
    await page.goto("/patent-parse");
    await page.getByRole("button", { name: /^四篇密封专利/ }).click();
    await workspace.getByRole("status", { name: "正在读取解析记录…" }).waitFor();
    assert.equal(await form.count(), 0);
    assert.equal(await workspace.getByText(/取消解析|解析中…/).count(), 0);
    pending.resolve();
    await workspace.getByText("历史研判结论").waitFor();
    await verifySteps("解析结果");
    await workspace.getByRole("tab", { name: "专利详情 · 4" }).click();
    assert.equal(await workspace.getByRole("tablist", { name: "已解析文件" }).getByRole("tab").count(), 4);
    await documents.click();
    assert.equal(await input.inputValue(), data.analyses.map(item => item.fileName).join("\n"));
    await results.click();
    assert.equal(jobRequests.length, before);
    assert.equal(requests.length, 2);
  });

  await t.test("历史读取失败后只提供重新读取，重试不会提交解析", async () => {
    await page.route("**/api/agent/conversations/reload", route => route.fulfill({
      json: { conversation: { id: "reload", type: "analysis" }, searchResults: result },
    }));
    await page.route("**/api/agent/conversations/reload", route => route.fulfill({
      status: 503, json: { error: "暂时不能读取历史" },
    }), { times: 1 });
    await page.goto("/patent-parse?conversationId=reload");
    await button("重新读取").waitFor();
    assert.equal(await form.count(), 0);
    await button("重新读取").click();
    await workspace.getByRole("heading", { name: "密封装置" }).waitFor();
    assert.equal(requests.length, 2);
  });

  await t.test("综合研判说明下方的横向目录可以定位并展开章节", async () => {
    const data = {
      analyses: ["密封圈.pdf", "垫片.pdf"].map(fileName => ({ ...result.analyses[0], fileName })),
      summary: {
        overview: "结构对比", commonTechnicalProblems: [], commonTechnicalSolutions: [],
        technicalEffects: [], differences: ["密封方式不同。".repeat(300)], searchFocus: [],
      },
    };
    await page.route("**/api/agent/conversations/files", route => route.fulfill({
      json: { conversation: { id: "files", type: "analysis" }, searchResults: data },
    }));
    await page.goto("/patent-parse?conversationId=files");
    await workspace.getByRole("tab", { name: "综合研判", selected: true }).waitFor();
    assert.equal(await button("新建解析").count(), 0);
    const contents = workspace.getByRole("navigation", { name: "综合研判模块目录" });
    const intro = workspace.getByText(/^先查看各篇专利/);
    const titles = ["专利集合概况", "不同点分析", "综合评判"];
    assert.deepEqual(await contents.getByRole("button").allTextContents(), titles);
    for (const width of [320, 1440]) {
      await resize(width, 800);
      const description = await intro.boundingBox();
      const bar = await contents.boundingBox();
      assert.ok(bar.y >= description.y + description.height && bar.y - description.y - description.height <= 24);
      assert.ok(await contents.evaluate(el => el.scrollWidth <= el.clientWidth));
      const buttons = await contents.getByRole("button").evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
      assert.equal(new Set(buttons).size, 1, "目录横向排列");
    }
    for (const name of titles.toReversed()) {
      await contents.getByRole("button", { name, exact: true }).click();
      const target = workspace.getByRole("article", { name, exact: true });
      await target.getByRole("button", { name: "收起" + name }).waitFor();
      await target.and(page.locator(":focus")).waitFor();
      const bar = await contents.boundingBox();
      assert.ok((await target.boundingBox()).y >= bar.y + bar.height - 1, "目标章节不被目录遮挡");
    }
    const tabs = workspace.getByRole("tablist", { name: "专利解析结果视图" });
    for (const width of [375, 1440]) {
      await resize(width, 800);
      await contents.getByRole("button", { name: "不同点分析" }).click();
      await workspace.getByRole("article", { name: "不同点分析" }).and(page.locator(":focus")).waitFor();
      const top = await tabs.boundingBox();
      const bar = await contents.boundingBox();
      assert.ok(Math.abs(bar.y - top.y - top.height) <= 1, width + "px 下吸顶目录紧贴标签栏");
    }
  });

  await t.test("上传历史保留选中的专利，重新解析前需要重新选择文件", async () => {
    await workspace.getByRole("tab", { name: /专利详情/ }).click();
    const file = workspace.getByRole("tab", { name: "垫片.pdf" });
    await file.click();
    await documents.click();
    assert.equal(await button("上传文件").getAttribute("aria-pressed"), "true");
    assert.equal(await focus.inputValue(), "重点分析密封结构");
    assert.ok(await form.getByText(/重新选择文件/).isVisible());
    assert.ok(await start.isDisabled());
    await results.click();
    assert.equal(await file.getAttribute("aria-selected"), "true");
    assert.equal(requests.length, 2);
    assert.deepEqual(errors, []);
  });

  await t.test("处理多篇文献时不显示明细、取消或部分结果，返回对话后后台继续处理", async () => {
    const items = ["CN224582269U", "CN224582270U", "CN224582271U", "CN224582272U"]
      .map((name, index) => ({ name, stage: index < 2 ? "已完成" : "解析中" }));
    job = {
      ...job, status: "running", completed: 2, total: 4, stage: "解析专利（最多并行2篇）", items,
      data: { analyses: items.slice(0, 2).map(({ name }) => ({ ...result.analyses[0], fileName: name })) },
    };
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto("/patent-parse?conversationId=demo");
    const progress = workspace.getByRole("region", { name: "解析任务进度" });
    const loading = progress.getByRole("status", { name: "正在解析专利（已完成 2/4 篇）…" });
    await loading.waitFor();
    await verifySteps("专利文献");
    assert.equal(await workspace.locator('[data-loading="true"]').count(), 1);
    assert.equal(await workspace.getByRole("progressbar").count(), 0);
    for (const width of [1440, 320]) {
      await resize(width, 760);
      const heading = await workspace.getByRole("heading", { name: "专利文献" }).boundingBox();
      const bar = await loading.boundingBox();
      const surface = await form.boundingBox();
      assert.ok(bar.y > heading.y + heading.height && bar.y + bar.height <= surface.y);
      assert.ok(Math.abs(bar.x - surface.x) < 1 && Math.abs(bar.width - surface.width) < 1,
        `${width}px 下进度提示和表单对齐，实际位置及宽度为 ${bar.x}/${bar.width}、${surface.x}/${surface.width}`);
      assert.ok(await progress.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    assert.equal(await workspace.getByText(/解析明细|取消解析|查看已完成结果|返回任务进度/).count(), 0);
    assert.equal(await progress.getByRole("button").count(), 0);
    assert.ok(await results.isDisabled());
    await results.click({ force: true });
    await verifySteps("专利文献");
    assert.equal(await workspace.getByRole("tablist", { name: "已解析文件" }).count(), 0);
    await back.click();
    await page.getByLabel("专利问题", {exact:true}).waitFor();
    assert.equal(job.status, "running");
    assert.deepEqual(errors, []);
  });
});
