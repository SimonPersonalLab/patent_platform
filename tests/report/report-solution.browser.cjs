const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 开发服务上走真实的标签切换、选篇和提交交互，拦截解析及报告接口，不写入用户的历史记录。
const solution = "电池模组两端安装温度传感器，控制器按温差独立调节各支路的冷却流量。";
const raw = "背景技术和不参与比对的说明。\n技术方案\n" + solution;
const plan = {
  mode: "feature-semantic", preparationStage: "queries",
  features: [{ id: "F1", text: "电池温度反馈调节冷却流量", synonyms: [] }],
  routes: [{ id: "R1", purpose: "SEMANTIC", featureId: "F1", keywords: ["冷却流量"], ipcCodes: [] }],
};
const item = { id: "D1", title: "电池冷却装置", docNumber: "212485369", kind: "U", ipcCodes: [], abstract: "散热结构" };

test("检索报告沿用本次输入材料提取的技术方案", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function workspace(t, historyItems = []) {
    const page = await browser.newPage({ baseURL: process.env.REPORT_TEST_BASE_URL || "http://localhost:3000" });
    page.setDefaultTimeout(8000);
    t.after(() => page.close());
    const calls = { parses: [], searches: [], submissions: [], errors: [] };
    page.on("pageerror", error => calls.errors.push(error.message));
    const history = "**/api/agent/conversations?summary=1";
    const empty = route => route.fulfill({ json: { items: [] } });
    await page.route(history, route => route.fulfill({ json: { items: historyItems } }));
    await page.route("**/api/agent/disclosures", empty);
    await page.route("**/api/agent/reports/workspace", route => route.fulfill({ json: { revision: route.request().postDataJSON().revision + 1 } }));
    let report;
    const respond = (route, state, kind, data) => {
      report = { id: kind, workflowRunId: kind, conversationId: "conversation",
        status: "awaiting_approval", currentStage: kind, state, pendingApproval: { kind, data } };
      return route.fulfill({ json: { conversation: { id: "conversation" }, report } });
    };
    await page.route("**/api/agent/reports?conversationId=conversation", route => route.fulfill({ json: { report } }));
    await page.route("**/api/agent/patent-search-strategy", async route => {
      const form = await new Request(route.request().url(), {
        method: "POST", headers: route.request().headers(), body: route.request().postDataBuffer(),
      }).formData();
      const preview = form.get("solutionOnly") === "true";
      calls.parses.push({ source: form.has("file") ? "file" : "text", preview });
      await route.fulfill({ json: preview ? { technicalSolution: solution } : {
        disclosure: { technicalSolution: solution, keyTechnicalFeatures: ["温度传感器"] },
        retrievalPlan: plan, strategy: { topic: "电池冷却", keywords: ["冷却流量"] },
      } });
    });
    await page.route("**/api/agent/reports", route => {
      const body = route.request().postDataJSON();
      if (body.keywordInput) {
        const keywordPlan = {
          ...plan, features: [{ ...plan.features[0], text: body.keywordInput }],
          routes: [{ ...plan.routes[0], purpose: "TOPIC", id: "keyword-input", keywords: [body.keywordInput] }],
        };
        const manualSearch = { topic: body.keywordInput, formula: '(("冷却流量"))' };
        return respond(route, { keywordPlan, manualSearch }, "strategy", { manualSearch });
      }
      if (!body.manualSearch) return respond(route, body, "strategy", body);
      calls.searches.push(body);
      return respond(route, { manualSearch: body.manualSearch, retrievalPlan: body.featurePlan, disclosure: { technicalSolution: body.technicalSolution },
        searchResult: { items: [item], total: 1 } }, "document-selection", { items: [item] });
    });
    await page.route("**/api/agent/reports/*/resume", route => {
      const { kind, data } = route.request().postDataJSON();
      if (kind === "strategy") {
        return respond(route, { ...report.state, searchResult: { items: [item], total: 1 } }, "document-selection", { items: [item] });
      }
      calls.submissions.push(data);
      return route.fulfill({ status: 422, json: { error: "测试到提交为止" } });
    });
    await page.route("**/api/agent/reports/direct", route => {
      calls.submissions.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { error: "测试到提交为止" } });
    });
    await Promise.all([page.waitForResponse(history), page.goto("/report")]);
    const tab = name => page.getByRole("tab", { name }).click();
    const button = name => page.getByRole("button", { name, exact: true });
    const target = page.locator("#report-target-solution");
    async function checkSolution() {
      await page.waitForFunction(expected => document.querySelector("#report-target-solution")?.value === expected, solution);
      assert.equal(await page.getByText("已带入提取的技术方案").count(), 0);
      assert.equal(await target.inputValue(), solution);
      assert.equal(await button("导入交底书").count(), 0);
      assert.deepEqual(calls.errors, []);
    }
    return { page, calls, tab, button, target, checkSolution, respond };
  }

  async function historyWorkspace(t, records) {
    const entries = Object.entries(records).map(([id, record]) => ({ id, type: "report", title: record.title }));
    const workspacePage = await workspace(t, entries);
    const { page } = workspacePage;
    for (const { id } of entries) {
      const { stage, state, data } = records[id];
      const completed = stage === "completed";
      await page.route("**/api/agent/reports?conversationId=" + id, route => route.fulfill({ json: { report: {
        id, conversationId: id, workflowRunId: id, currentStage: stage, state,
        status: completed ? "completed" : "awaiting_approval",
        pendingApproval: completed ? null : { kind: stage, data },
      } } }));
    }
    await page.route("**/api/agent/reports/*/evaluation-draft", route => route.fulfill({ json: {} }));
    const open = async (id, heading) => {
      await page.getByTitle(records[id].title).click();
      await page.getByRole("heading", { name: heading, level: 2, exact: true }).waitFor();
    };
    return { ...workspacePage, open };
  }

  const reviewed = {
    disclosure: { technicalSolution: solution, inventionName: "温差控制" },
    generatedFormula: '"电池" AND "冷却"',
    classifications: [{ patent: item, classification: { category: "A", featureMappings: [],
      comparisonSummary: { similarities: "均采用温度传感器", differences: "支路调节方式不同" } } }],
    evaluationConfirmation: { proposalName: "电池温差控制", isUsedOnProduct: true, isStandardEssentialPatent: false },
    evaluation: { usageProspect: "高", authorizationProspect: "中", proposalGrade: "B" },
    conclusion: "建议核对各支路的调节方式。",
  };

  await t.test("历史检索条件在已完成、评估和预览阶段均可恢复，切换记录不沿用其他筛选", async t => {
    const manualSearch = {
      formula: '"水泵" AND "转速"', docNumber: "CN212485369U", applicant: "示例企业", kind: "U",
      appDateFrom: "2020-01-01", appDateTo: "2021-02-01", dateFrom: "2021-01-01", dateTo: "2022-12-31",
      sortBy: "pub_date_asc", keywords: [], ipcCodes: [],
    };
    const { page, open, tab, button, calls } = await historyWorkspace(t, {
      done: { title: "已完成的手动检索", stage: "completed", state: { ...reviewed, generatedFormula: manualSearch.formula, manualSearch } },
      evaluation: { title: "待评估的自动检索", stage: "evaluation-input", state: { ...reviewed,
        evaluationDraft: { proposalName: "修改后的草稿", isUsedOnProduct: false, isStandardEssentialPatent: true } }, data: {} },
      preview: { title: "待下载的检索报告", stage: "final-report", state: reviewed, data: { disclosure: reviewed.disclosure } },
      direct: { title: "未检索的直接比对", stage: "completed", state: { ...reviewed, directReport: true, generatedFormula: "" } },
    });
    const query = page.locator("#manual-query");
    await open("done", "报告预览");
    const article = page.getByRole("article", { name: "完整专利检索报告" });
    assert.ok((await article.innerText()).includes(reviewed.conclusion));
    await tab("专利检索");
    assert.equal(await query.inputValue(), manualSearch.formula);
    await button("高级筛选 (6)").click();
    for (const [name, field] of Object.entries({
      公开号: "docNumber", 申请人: "applicant", 专利类型: "kind", 排序方式: "sortBy",
      "申请日（起始）": "appDateFrom", "申请日（结束）": "appDateTo",
      "公开日期（起始）": "dateFrom", "公开日期（结束）": "dateTo",
    })) assert.equal(await page.getByLabel(name, { exact: true }).inputValue(), manualSearch[field], name);
    await button("取消").click();
    await button("清空条件").click();
    await tab("生成报告");
    assert.ok((await article.innerText()).includes(manualSearch.formula));
    await tab("专利检索");
    assert.equal(await query.inputValue(), "");
    assert.ok(await button("高级筛选").isVisible());
    await open("evaluation", "确认提案评估");
    assert.equal(await page.locator("#report-proposal-name").inputValue(), "修改后的草稿");
    assert.ok(await page.locator('[name="report-isUsedOnProduct"][value="false"]').isChecked());
    assert.ok(await page.locator('[name="report-isStandardEssentialPatent"][value="true"]').isChecked());
    await tab("专利检索");
    assert.equal(await query.inputValue(), reviewed.generatedFormula);
    assert.ok(await button("高级筛选").isVisible());
    await open("preview", "报告预览");
    assert.equal(await page.locator("#final-report-conclusion").inputValue(), reviewed.conclusion);
    for (const value of [reviewed.generatedFormula, reviewed.evaluationConfirmation.proposalName, item.title, "支路调节方式不同"])
      assert.ok((await article.innerText()).includes(value), value);
    assert.ok(await button("下载 Word 文件").isEnabled());
    await page.locator("#final-report-conclusion").fill("新的结论");
    await tab("专利检索");
    assert.equal(await query.inputValue(), reviewed.generatedFormula);
    await tab("生成报告");
    assert.equal(await page.locator("#final-report-conclusion").inputValue(), "新的结论");
    await open("direct", "报告预览");
    await tab("专利检索");
    assert.equal(await query.inputValue(), "");
    assert.ok(await button("高级筛选").isVisible());
    assert.deepEqual(calls.searches, []);
    await open("done", "报告预览");
    await tab("专利检索");
    await button("检索专利").click();
    await page.getByRole("heading", { name: /专利检索结果/ }).waitFor();
    assert.equal(calls.searches.length, 1);
    for (const [field, value] of Object.entries(manualSearch))
      assert.deepEqual(calls.searches[0].manualSearch[field], value, field);
    assert.deepEqual(calls.errors, []);
  });

  await t.test("旧版历史检索式切换标签保留编辑，切换记录时清除上一条的关键词草稿和预览", async t => {
    const legacy = (title, keyword) => ({
      title, stage: "strategy", data: {}, state: {
        strategy: { topic: title, keywords: [keyword], ipcCodes: [], kind: "B" }, generatedFormula: '"' + keyword + '"',
      },
    });
    const { page, tab, button, calls, open } = await historyWorkspace(t, {
      first: legacy("电池检索记录", "电池"), second: legacy("泵体检索记录", "泵体"),
    });
    await open("first", "检索式");
    const term = page.getByLabel("添加检索关键词", { exact: true });
    const preview = page.getByRole("textbox", { name: "检索式", exact: true });
    await term.fill("待添加的关键词");
    await preview.fill('"手动编辑"');
    await tab("专利检索");
    await tab("生成检索式");
    assert.equal(await term.inputValue(), "待添加的关键词");
    assert.equal(await preview.inputValue(), '"手动编辑"');
    await tab("专利检索");
    await open("second", "检索式");
    assert.equal(await term.inputValue(), "");
    assert.match(await preview.inputValue(), /泵体/);
    await tab("专利检索");
    assert.equal(await page.locator("#manual-query").inputValue(), '"泵体"');
    await button("高级筛选 (1)").click();
    assert.equal(await page.getByLabel("专利类型", { exact: true }).inputValue(), "B");
    await button("应用筛选").click();
    await button("检索专利").click();
    await page.getByRole("heading", { name: /专利检索结果/ }).waitFor();
    assert.equal(calls.searches[0].manualSearch.kind, "B");
    assert.equal(calls.searches[0].manualSearch.formula, '"泵体"');
    assert.deepEqual(calls.searches[0].manualSearch.keywords, []);
    assert.deepEqual(calls.errors, []);
  });

  await t.test("历史报告材料和复核步骤可从任务恢复已选文献、补充公开号、上传文件和比对结果", async t => {
    const state = {
      ...reviewed, searchResult: { items: [item], total: 1 }, selectedPatentIds: [item.id],
      additionalPatents: [{ ...item, id: "D2", docNumber: "234567890" }],
      uploadedReferences: [{ id: "upload", fileName: "参考文献.pdf", pubDate: "2022-06-01", availableSections: [] }],
    };
    const { page, open, tab, button, calls, target } = await historyWorkspace(t, {
      selection: { title: "已保存选篇记录", stage: "document-selection", state, data: {} },
      review: { title: "已保存比对记录", stage: "classification-review", state },
      strategy: { title: "另一条检索式记录", stage: "strategy", state: { disclosure: reviewed.disclosure,
        strategy: { topic: "电池冷却" }, retrievalPlan: plan, generatedFormula: '"冷却流量"' }, data: {} },
    });
    await open("selection", /专利检索结果/);
    await tab("生成报告");
    assert.equal(await target.inputValue(), solution);
    assert.ok(await button("移除 " + item.title).isVisible());
    assert.equal(await page.locator("#report-numbers").inputValue(), "");
    assert.ok(await page.getByRole("list", { name: "已添加的对比文献" }).getByText("CN234567890U").isVisible());
    assert.equal(await page.getByLabel("参考文献.pdf 公开日").inputValue(), "2022-06-01");
    await tab("专利检索");
    assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).isChecked());
    await button("专利检索").click();
    assert.equal(await page.locator("#manual-query").inputValue(), reviewed.generatedFormula);
    await open("review", "复核文献比对");
    const cell = page.getByRole("cell", { name: /支路调节方式不同/ });
    await cell.waitFor();
    assert.equal(await page.getByRole("button", { name: /修改报告材料|补充专利文献|复制完整检索式/ }).count(), 0);
    assert.equal(await page.getByText("完整检索式", { exact: true }).count(), 0);
    assert.equal(await page.getByLabel("检索式正文").count(), 0);
    assert.equal(await page.getByText(state.generatedFormula, { exact: true }).count(), 0);
    const category = page.getByRole("combobox", { name: item.title + "的专利类型" });
    await category.click();
    await page.getByRole("option", { name: "不纳入报告" }).click();
    assert.ok(await cell.isVisible());
    assert.equal(await category.textContent(), "不纳入报告");
    await category.click();
    await page.getByRole("option", { name: "A", exact: true }).click();
    assert.equal(await category.textContent(), "A");
    await tab("专利检索");
    assert.equal(await page.locator("#manual-query").inputValue(), reviewed.generatedFormula);
    await open("strategy", "检索式");
    await tab("专利检索");
    assert.equal(await page.locator("#manual-query").inputValue(), '"冷却流量"');
    await tab("生成报告");
    assert.equal(await page.locator("#report-numbers").inputValue(), "");
    assert.equal(await button("移除 参考文献.pdf").count(), 0);
    assert.deepEqual(calls.errors, []);
    assert.deepEqual(calls.parses, []);
    assert.deepEqual(calls.submissions, []);
  });

  await t.test("从侧栏打开历史报告，首次进入技术方案即显示已存内容，切换视图保留手动编辑和清空", async t => {
    const features = ["进出口温差检测", "按需调节水泵转速"];
    const searchResult = { items: [item], total: 1 };
    const record = (title, disclosure) => ({
      title, stage: "document-selection", data: searchResult,
      state: { disclosure, retrievalPlan: plan, strategy: { topic: title }, searchResult },
    });
    const { page, tab, button, calls, open } = await historyWorkspace(t, {
      battery: record("电池冷却历史报告", { technicalSolution: solution, keyTechnicalFeatures: ["温度传感器"] }),
      pump: record("水泵调速历史报告", { technicalSolution: "", keyTechnicalFeatures: features }),
    });
    const input = page.getByLabel("技术方案文本");
    const showSource = async id => {
      await open(id, /专利检索结果/);
      await tab("生成检索式");
      await input.waitFor();
    };
    await input.fill("上一条记录的草稿");
    await showSource("battery");
    const first = await input.inputValue();
    await button("检索式").click();
    await button("技术方案").click();
    assert.equal(await input.inputValue(), solution);
    assert.equal(first, solution, "首次显示应与从检索式返回后相同");
    await input.fill("用户改过的技术方案");
    await tab("专利检索");
    await tab("生成检索式");
    assert.equal(await input.inputValue(), "用户改过的技术方案");
    await button("清空文本").click();
    await button("检索式").click();
    await button("技术方案").click();
    assert.equal(await input.inputValue(), "");
    await showSource("pump");
    assert.equal(await input.inputValue(), features.join("，"));
    await showSource("battery");
    assert.equal(await input.inputValue(), solution);
    assert.deepEqual(calls.parses, []);
    assert.deepEqual(calls.errors, []);
  });

  await t.test("桌面和窄屏切换步骤均保留评估草稿、选篇和检索式", async t => {
    const { page, button, calls, respond, tab } = await workspace(t);
    const items = Array.from({ length: 50 }, (_, i) => ({ ...item, id: "D" + (i + 1) }));
    const state = {
      disclosure: { technicalSolution: solution }, strategy: { topic: "电池冷却", keywords: ["冷却流量"] },
      retrievalPlan: plan, generatedFormula: '"冷却流量"', selectedPatentIds: [item.id], searchResult: { items, total: 123 },
    };
    const events = [];
    await page.route("**/api/agent/reports?conversationId=navigation", route =>
      respond(route, state, "evaluation-input", {}));
    await page.route("**/api/agent/reports/*/evaluation-draft", route => {
      events.push(route.request().postDataJSON().proposalName);
      return route.fulfill({ json: {} });
    });
    await page.route("**/api/agent/reports/*/back", route => {
      const { kind } = route.request().postDataJSON();
      events.push(kind);
      if (kind === "evaluation-input") return respond(route, state, "classification-review", []);
      if (kind === "classification-review") return respond(route, state, "document-selection", { items });
      return respond(route, state, "strategy", state);
    });
    async function navigate(title, label) {
      const nav = page.getByRole("navigation", { name: "当前功能步骤" });
      const action = nav.getByRole("button", { name: label, exact: true });
      await action.waitFor();
      assert.equal(await nav.locator('[aria-current="step"]').getAttribute("aria-label"), title);
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 920 });
        assert.ok(await nav.evaluate(el => el.scrollWidth <= el.clientWidth), label + " 导航不溢出 " + width);
      }
      await action.click();
      assert.equal(await action.getAttribute("aria-current"), "step");
    }
    await page.goto("/report?conversationId=navigation");
    const savedDraft = page.waitForResponse("**/api/agent/reports/*/evaluation-draft");
    await page.locator("#report-proposal-name").fill("温差控制");
    await navigate("确认提案评估", "复核文献比对");
    await navigate("复核文献比对", "报告材料");
    await navigate("报告材料", "复核文献比对");
    await tab("专利检索");
    await navigate("专利检索", "专利检索结果");
    await button("带入报告").click();
    await page.getByRole("heading", { name: "报告材料", level: 2 }).waitFor();
    await tab("专利检索");
    assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).first().isChecked());
    assert.equal(await page.locator("#manual-query").count(), 0);
    await page.getByRole("searchbox", { name: "筛选本次结果" }).fill("电池");
    await button("下一页").click();
    await navigate("专利检索结果", "专利检索");
    assert.equal(await page.locator("#manual-query").inputValue(), state.generatedFormula);
    assert.equal(await page.getByRole("heading", { name: /专利检索结果/ }).count(), 0);
    await page.locator("#manual-query").fill("改过的检索草稿");
    await navigate("专利检索", "专利检索结果");
    assert.equal(await page.getByRole("searchbox", { name: "筛选本次结果" }).inputValue(), "电池");
    assert.ok(await button("上一页").isEnabled());
    await button("上一页").click();
    assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).first().isChecked());
    await savedDraft;
    assert.deepEqual(events, ["温差控制"], "浏览历史页面只保存评估草稿，不回退后端工作流");
    await button("专利检索").click();
    assert.equal(await page.locator("#manual-query").inputValue(), "改过的检索草稿");
    await tab("生成检索式");
    assert.equal(await button("修改检索式").count(), 0);
    await navigate("技术方案", "检索式");
    await navigate("检索式", "技术方案");
    await navigate("技术方案", "检索式");
    assert.equal(await page.locator("#report-search-topic").inputValue(), "电池冷却");
    await tab("专利检索");
    await navigate("专利检索", "专利检索结果");
    assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).first().isChecked());
    assert.deepEqual(events, ["温差控制"], "浏览历史页面只保存评估草稿，不回退后端工作流");
    assert.deepEqual(calls.errors, []);
  });

  await t.test("关键词生成后能从零条命中的结果页返回，原检索式和检索条件独立保留", async t => {
    const { page, tab, button, respond, calls } = await workspace(t);
    await button("输入关键词").click();
    await page.getByLabel("检索关键词").fill("冷却流量");
    assert.ok(await button("检索式").isDisabled());
    await button("生成检索式").click();
    await button("技术方案").click();
    await button("检索式").click();
    await button("生成检索式").click();
    assert.ok(await button("专利检索结果").isDisabled());
    await page.locator("#manual-query").fill("无匹配的检索词");
    await page.route("**/api/agent/reports", route => respond(route, {
      manualSearch: route.request().postDataJSON().manualSearch, searchResult: { items: [], total: 0 },
    }, "document-selection", { items: [] }));
    await button("检索专利").click();
    await page.getByText("本次没有检索到可选专利").waitFor();
    await button("专利检索").click();
    assert.ok(await button("专利检索结果").isEnabled());
    await tab("生成检索式");
    assert.ok(await button("技术方案").isVisible());
    assert.equal(await page.locator("#report-search-topic").inputValue(), "冷却流量");
    await tab("专利检索");
    assert.equal(await page.locator("#manual-query").inputValue(), "无匹配的检索词");
    await button("专利检索结果").click();
    await page.getByText("本次没有检索到可选专利").waitFor();
    assert.deepEqual(calls.errors, []);
  });

  await t.test("检索后单独显示结果，返回可修改筛选并重新检索", async t => {
    const { page, button, calls, tab } = await workspace(t);
    assert.ok(await button("检索式").isDisabled());
    await tab("生成报告");
    assert.equal(await button("去检索专利").count(), 0);
    await tab("专利检索");
    assert.ok(await button("专利检索结果").isDisabled());
    const query = page.locator("#manual-query");
    const results = page.getByRole("heading", { name: /专利检索结果/ });
    await query.fill("电池");
    await button("高级筛选").click();
    await page.getByLabel("申请人", { exact: true }).fill("测试企业");
    await button("应用筛选").click();
    await button("检索专利").click();
    await results.waitFor();
    assert.equal(await query.count(), 0);
    await tab("生成检索式");
    assert.ok(await button("检索式").isDisabled());
    assert.equal(await button("修改检索式").count(), 0);
    await tab("专利检索");
    await button("专利检索").click();
    assert.ok(await button("专利检索结果").isEnabled());
    assert.equal(await query.inputValue(), "电池");
    assert.match(await page.getByRole("list", { name: "当前筛选条件" }).innerText(), /申请人 测试企业/);
    await query.fill("冷却");
    await button("检索专利").click();
    await results.waitFor();
    assert.equal(await query.count(), 0);
    assert.deepEqual(calls.searches.map(({ manualSearch }) => manualSearch.formula), ["电池", "冷却"]);
    assert.equal(calls.searches[1].manualSearch.applicant, "测试企业");
    await button("专利检索").click();
    await button("清空条件").click();
    await query.fill("CN212485369U");
    await button("检索专利").click();
    await results.waitFor();
    assert.equal(calls.searches[2].manualSearch.docNumber, "CN212485369U");
    await button("专利检索").click();
    assert.equal(await query.inputValue(), "CN212485369U");
    assert.deepEqual(calls.errors, []);
  });

  for (const source of ["file", "text"]) {
    await t.test(source + " 生成检索式后切换、修改检索条件和选篇均无需重传", async t => {
      const { page, tab, button, calls, target, checkSolution } = await workspace(t);
      await tab("生成报告");
      await target.fill("独立的报告草稿");
      await tab("生成检索式");
      assert.ok(await button("检索式").isDisabled());
      if (source === "file") {
        await button("上传交底书").click();
        await page.locator("#report-disclosure-file").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from(raw) });
      } else await page.getByLabel("技术方案文本").fill(raw);
      await button("生成检索式").click();
      await page.getByRole("heading", { name: "检索式", exact: true }).waitFor();
      await page.locator("#report-search-topic").fill("修改后的电池冷却主题");
      await tab("生成报告");
      assert.equal(await target.inputValue(), "独立的报告草稿");
      const latest = button("带入最新技术方案");
      const viewport = page.viewportSize();
      if (source === "text") await page.setViewportSize({ width: 375, height: 812 });
      const [left, right, field] = await Promise.all([latest, button("导入交底书"), target].map(el => el.boundingBox()));
      const gap = right.x - left.x - left.width;
      assert.ok(gap >= 0 && gap <= 12, "带入最新技术方案紧邻导入交底书左侧");
      assert.ok(Math.abs(left.y + left.height / 2 - right.y - right.height / 2) < 1);
      assert.ok(left.x >= field.x && Math.abs(right.x + right.width - field.x - field.width) < 1);
      await latest.click();
      await checkSolution();
      await target.fill("");
      await target.fill("调整后的比对方案");
      await button("重置待比对的技术方案").click();
      await checkSolution();
      if (source === "text") await page.setViewportSize(viewport);
      await tab("专利检索");
      await page.locator("#manual-query").fill("电池散热");
      await button("检索专利").click();
      await page.getByRole("heading", { name: /专利检索结果/ }).waitFor();
      await tab("生成检索式");
      assert.equal(await button("修改检索式").count(), 0);
      assert.ok(await button("技术方案").isVisible());
      assert.equal(await page.locator("#report-search-topic").inputValue(), "修改后的电池冷却主题");
      await tab("专利检索");
      await page.getByRole("heading", { name: /专利检索结果/ }).waitFor();
      await page.goto("/report?conversationId=conversation");
      await page.getByRole("checkbox", { name: /选择专利/ }).check();
      await button("带入报告").click();
      await checkSolution();
      assert.equal(calls.searches[0].technicalSolution, solution);
      await Promise.all([page.waitForResponse("**/api/agent/reports/*/resume"), button("生成检索报告").click()]);
      assert.equal(calls.submissions[0].technicalSolution, solution);
      assert.deepEqual(calls.parses, [{ source, preview: false }]);
    });
  }
  await t.test("使用生成的检索式选篇时沿用任务中的原始方案", async t => {
    const { page, button, target, calls, tab, checkSolution } = await workspace(t);
    await page.getByLabel("技术方案文本").fill(raw);
    await button("生成检索式").click();
    await page.getByRole("heading", { name: "检索式", exact: true }).waitFor();
    await button("生成检索式").click();
    assert.ok(await button("专利检索结果").isDisabled());
    await button("检索专利").click();
    await page.getByRole("checkbox", { name: /选择专利/ }).check();
    await tab("生成检索式");
    await button("技术方案").click();
    await page.getByRole("heading", { name: "技术方案", exact: true }).waitFor();
    assert.equal(await button("修改检索式").count(), 0);
    await button("检索式").click();
    assert.equal(await page.locator("#report-search-topic").inputValue(), "电池冷却");
    await tab("专利检索");
    assert.ok(await page.getByRole("checkbox", { name: /选择专利/ }).isChecked());
    assert.equal(calls.parses.length, 1);
    await button("带入报告").click();
    await checkSolution();
    assert.equal(await target.isEditable(), true);
    await button("清空待比对的技术方案").click();
    assert.equal(await target.inputValue(), "");
    assert.ok(await button("生成检索报告").isDisabled());
    await button("重置待比对的技术方案").click();
    await checkSolution();
    assert.equal(calls.searches.length, 1);
    assert.equal(calls.searches[0].manualSearch.exploration.mode, "hybrid");
    assert.equal(calls.searches[0].manualSearch.exploration.semanticText, calls.searches[0].featurePlan.features[0].text);
    assert.equal(calls.searches[0].technicalSolution, solution);
    assert.equal(calls.searches[0].featurePlan.features[0].id, "F1");
    await Promise.all([page.waitForResponse("**/api/agent/reports/*/resume"), button("生成检索报告").click()]);
    assert.deepEqual(calls.submissions[0].selectedPatentIds, ["D1"]);
    assert.equal(calls.submissions[0].technicalSolution, undefined);
    await target.fill("");
    const changed = "根据电池模组的温度变化调节各并联支路中的冷却液流量。";
    await target.fill(changed);
    await Promise.all([page.waitForResponse("**/api/agent/reports/*/resume"), button("生成检索报告").click()]);
    assert.deepEqual(calls.submissions[1].selectedPatentIds, ["D1"]);
    assert.equal(calls.submissions[1].technicalSolution, changed);
  });
  await t.test("未生成检索式时按需提取一次，切换文件和关键词保留独立报告草稿", async t => {
    const { page, tab, button, calls, target, checkSolution } = await workspace(t);
    await page.getByLabel("技术方案文本").fill(raw);
    await tab("生成报告");
    await checkSolution();
    await tab("生成检索式");
    await tab("生成报告");
    await checkSolution();
    await page.route("**/api/agent/reports/materials/lookup", route => route.fulfill({ json: {
      publications: [{ docNumber: "CN212485369U", title: "电池冷却装置" }],
    } }));
    await page.locator("#report-numbers").fill("CN212485369U");
    await button("添加公开号").click();
    await Promise.all([page.waitForResponse("**/api/agent/reports/direct"), button("生成检索报告").click()]);
    assert.equal(calls.submissions[0].technicalSolution, solution);
    const edited = "手动修改过的方案独立于新上传的文件";
    await target.fill(edited);
    await tab("生成检索式");
    await button("上传交底书").click();
    await page.locator("#report-disclosure-file").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from(raw) });
    await tab("生成报告");
    assert.equal(await target.inputValue(), edited);
    await tab("生成检索式");
    await button("输入关键词").click();
    await page.getByLabel("检索关键词").fill("温度传感器");
    await tab("生成报告");
    assert.equal(await target.inputValue(), edited);
    assert.ok(await button("导入交底书").isVisible());
    assert.deepEqual(calls.parses, [{ source: "text", preview: true }]);
    assert.equal(calls.searches.length, 0);
  });
});
