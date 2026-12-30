require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) =>
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename,
  );
const {
  initialState,
  commandSchema,
  stateSchema,
} = require("../../src/modules/disclosure/contracts.ts");
const {
  applyModelResult,
  checkDisclosure,
} = require("../../src/modules/disclosure/domain/quality.ts");

test("按正文所需的图类型核对整份附件，图区分缺失、未识别与格式不合格", () => {
  const state = initialState();
  const quote = "控制器按电池温度切换循环泵的运行状态。";
  state.sections.technicalSolution = quote;
  state.problemDetection = {
    sections: { ...state.sections },
    issues: [],
    figureRequirements: [{ type: "flowchart", quote }],
  };
  const findings = () => checkDisclosure(state).filter(issue => issue.message.includes(quote));
  assert.match(findings()[0].message, /未上传附图.*流程图/);
  const image = { id: crypto.randomUUID(), name: "figure.png", caption: "控制状态", detection: "passed", reason: "" };
  state.images = [image];
  assert.match(findings()[0].message, /尚未确认.*流程图/);
  state.images = [{ ...image, imageType: "engineering" }];
  assert.match(findings()[0].message, /已上传的附图缺少流程图/);
  state.images = [{ ...image, imageType: "flowchart", detection: "warning" }];
  assert.match(findings()[0].message, /已有流程图未通过格式检测/);
  state.images = [{ ...image, imageType: "flowchart" }];
  assert.equal(findings().length, 0);
  state.images = [];
  state.sections.technicalSolution = "方案已经修改。";
  assert.equal(findings().length, 0);
});
const {
  getUserTechnicalSolution,
  inspectTechnicalSolution,
  isTechnicalSolutionPolish,
  applyExtractedUserSolution,
} = require("../../src/modules/disclosure/domain/technical-solution-policy.ts");
const original =
  "温度传感器进行采集模组温度，控制器进行比较温差并调节水泵转速。温差大于5摄氏度时设置80%占空比。";
const polished =
  "温度传感器采集模组温度；控制器比较温差并调节水泵转速。\n温差大于5摄氏度时设置80%占空比。";
const stateWithSolution = (text = original) => {
  const state = initialState();
  state.sections.technicalSolution = text;
  state.sources.push({
    id: "user-original",
    label: "用户编辑：technicalSolution",
    text,
  });
  return state;
};
const stateWithChapters = () => {
  const state = stateWithSolution();
  state.problemDetection = { sections: { ...state.sections }, issues: [],
    completeness: { level: "complete", reason: "已说明温差与泵速的关系。", missingItems: [] } };
  for (const [section, text] of Object.entries({
    techBackground: "用户确认的背景",
    beneficialEffects: "已确认效果",
    protectionPoints: "已确认保护点",
  })) {
    state.sections[section] = text;
    state.sources.push({ id: section, label: `用户编辑：${section}`, text });
  }
  return state;
};
const command = (action, extra = {}) =>
  commandSchema.parse({
    action,
    baseVersion: 0,
    operationId: crypto.randomUUID(),
    message: "测试",
    ...extra,
  });
const result = (patches = []) => ({
  reply: "已整理",
  facts: [],
  questions: [],
  issues: [],
  patches,
});
test("章节联动提醒不作为技术方案检测问题，历史提醒也能识别", () => {
  const { sectionImpactsFor, isSectionImpactReminder } = require("../../src/modules/disclosure/domain/dependencies.ts");
  const state = stateWithSolution();
  state.sectionImpacts = ["technicalField", "techBackground", "protectionPoints"].flatMap(section => sectionImpactsFor(section));
  const notices = state.sectionImpacts.filter(item => item.affectedSection === "technicalSolution").map(item => item.reason);
  const checks = checkDisclosure(state);
  for (const message of notices) {
    assert.ok(!checks.some(item => item.section === "technicalSolution" && item.message === message));
    assert.equal(isSectionImpactReminder(message), true);
  }
  assert.equal(isSectionImpactReminder("方案问题检测：采集范围未说明"), false);
  assert.ok(state.sectionImpacts.length > 0, "保留原有章节关联记录");
});
test("只有问题检测与优化成功后才替换原结果，部分失败时不混入本轮问题", () => {
  const state = stateWithSolution();
  const issue = { section: "technicalSolution", severity: "warning", message: "方案问题检测：需要补充条件" };
  const updated = { ...issue, message: "方案问题检测：尚未说明控制范围" };
  const checked = applyModelResult(state, { ...result(), issues: [issue] }, command("optimize-solution"));
  assert.deepEqual(checked.problemDetection.issues, [issue]);
  assert.ok(checkDisclosure(checked).some(item => item.message === issue.message));
  for (const action of ["check-solution", "check", "draft"]) {
    const other = applyModelResult(checked, { ...result(), issues: [updated] }, command(action));
    assert.deepEqual(other.problemDetection, checked.problemDetection);
    assert.ok(!other.issues.some(item => item.message === updated.message));
  }
  const failure = { ...issue, message: "问题检测工具暂未完成：附表第 2 批未完成核查。" };
  const failed = applyModelResult(checked, { ...result(), issues: [updated, failure] }, command("optimize-solution"));
  assert.deepEqual(failed.problemDetection, checked.problemDetection);
  assert.ok(failed.issues.some(item => item.message === failure.message));
  assert.ok(!failed.issues.some(item => item.message === updated.message));
  const rechecked = applyModelResult(failed, { ...result(), issues: [updated] }, command("optimize-solution"));
  assert.deepEqual(rechecked.problemDetection.issues, [updated]);
  assert.ok(!checkDisclosure(rechecked).some(item => item.message === issue.message));
  const clean = applyModelResult(rechecked, result(), command("optimize-solution"));
  assert.deepEqual(clean.problemDetection.issues, []);
  assert.ok(!checkDisclosure(clean).some(item => item.message.startsWith("方案问题检测：")));
});

test("术语、单图、生成文档的章节核查分别更新自己的内容，短方案不自动提醒空泛", () => {
  const state = stateWithSolution("提升效率");
  const issue = { section: "technicalSolution", severity: "warning", message: "方案问题检测：需要补充条件" };
  const logic = { ...issue, message: "章节逻辑核查：请核对阀门编号。" };
  state.problemDetection = { sections: { ...state.sections }, issues: [issue] };
  state.issues = [issue, logic];
  state.questions = ["上次的问题"];
  state.suggestions = [{ section: "technicalSolution", content: original, reason: "旧建议" }];
  state.images = ["主泵", "阀体"].map(caption => ({ id: crypto.randomUUID(), caption, detection: "pending", reason: "" }));
  const keywords = [{ term: "效率", definition: "输出量与输入量的比值。" }];
  const imageChecks = state.images.map(image => ({ id: image.id, detection: "passed", reason: "合格" }));
  const output = { ...result(), keywords, imageChecks, issues: [], reply: "术语提取完成" };
  const terms = applyModelResult(state, output, command("explain-terms"));
  assert.deepEqual(terms, { ...state, keywords, messages: terms.messages });
  assert.equal(terms.messages.at(-1).text, output.reply);
  assert.ok(!checkDisclosure(terms).some(item => item.message.includes("空泛")));
  const images = applyModelResult(terms, { ...output, keywords: [] }, command("check-images", { imageId: state.images[0].id }));
  assert.equal(images.images[0].detection, "passed");
  assert.deepEqual(images.images[1], state.images[1]);
  assert.deepEqual(images.keywords, keywords);
  assert.ok(images.issues.some(item => item.message === logic.message));
  images.writingStep = 4;
  const document = applyModelResult(images, { ...result(), reply: "章节逻辑核查完成" }, command("check"));
  assert.equal(document.messages.at(-1).text, "章节逻辑核查完成");
  assert.ok(!document.issues.some(item => item.message === logic.message));
  assert.deepEqual(document.problemDetection, state.problemDetection);
  assert.deepEqual(document.questions, state.questions);
  assert.deepEqual(document.suggestions, state.suggestions);
  assert.deepEqual(document.keywords, keywords);
  assert.deepEqual(document.images, images.images);
});

test("旧版本的方案检测记录随编辑和保存保留，仅显示方案检测项", () => {
  const { savedSolutionIssues } = require("../../src/modules/disclosure/domain/solution-findings.ts");
  const state = stateWithSolution();
  const issue = { section: "technicalSolution", severity: "warning", message: "方案问题检测：需要补充条件" };
  state.issues = [issue, { ...issue, message: "核心技术方案较空泛，请补充具体实现步骤或连接关系。" }];
  state.sections.technicalSolution = "";
  state.issues = checkDisclosure(state);
  assert.deepEqual(savedSolutionIssues(state), [issue]);
});
function loadMocked(path, mocks) {
  const filename = require.resolve(path);
  delete require.cache[filename];
  const previous = Module._load;
  Module._load = function (request, ...args) {
    return Object.hasOwn(mocks, request)
      ? mocks[request]
      : previous.call(this, request, ...args);
  };
  try {
    return require(path);
  } finally {
    Module._load = previous;
  }
}

test("空白和仅有目标的方案必须提醒补充，具体的短方案可以通过", () => {
  for (const text of [
    "",
    "  \n",
    "提升效率",
    "本发明希望通过智能化技术优化系统并全面提升管理效率和可靠性",
    "使用先进AI技术对数据进行处理，实现智能管理和效率提升",
  ])
    assert.equal(inspectTechnicalSolution(text).ready, false);
  assert.match(inspectTechnicalSolution("").message, /未找到核心技术方案/);
  assert.match(inspectTechnicalSolution("提升效率").message, /空泛/);
  assert.equal(inspectTechnicalSolution(original).ready, true);
  assert.equal(
    inspectTechnicalSolution(
      "温度传感器采集模组温度，控制器比较温差并调节水泵转速。",
    ).ready,
    true,
  );
});

test("历史 AI 正文、专利和对话不能充当用户明确填写的核心方案", () => {
  const state = initialState();
  state.sections.technicalSolution = original;
  state.sources.push({ id: "patent", label: "检索专利", text: original });
  assert.equal(getUserTechnicalSolution(state), "");
  assert.ok(
    checkDisclosure(state).some((issue) =>
      issue.message.includes("未找到核心技术方案"),
    ),
  );
  state.sources.push({
    id: "user",
    label: "用户编辑：technicalSolution",
    text: original,
  });
  state.sources.push({
    id: "clear",
    label: "用户编辑：technicalSolution",
    text: "",
  });
  assert.equal(getUserTechnicalSolution(state), "", "清空原文不能回退到旧来源");
});

test("仅允许排版及冗余动词整理，阻止参数、部件、步骤或顺序变化", () => {
  assert.equal(isTechnicalSolutionPolish(original, polished), true);
  for (const candidate of [
    polished.replace("5摄氏度", "8摄氏度"),
    polished.replace("80%", "90%"),
    polished + "使用预测模型提前调节旁通阀。",
    polished.replace("水泵", "旁通阀"),
    polished.replace("采集模组温度", ""),
    "",
    polished.split("；").reverse().join("；"),
  ])
    if (candidate !== polished)
      assert.equal(isTechnicalSolutionPolish(original, candidate), false);
  assert.equal(isTechnicalSolutionPolish("参数为0.1。", "参数为01。"), false);
  assert.equal(
    isTechnicalSolutionPolish("输入为10、20。", "输入为1020。"),
    false,
  );
  assert.equal(isTechnicalSolutionPolish("温度为-10。", "温度为10。"), false);
  assert.equal(isTechnicalSolutionPolish("变量 A:B 触发控制。", "变量 AB 触发控制。"), false);
  assert.equal(isTechnicalSolutionPolish("读取 CAN ID。", "读取 CANID。"), false);
});

test("message 和 draft 不能生成技术方案，即使用户原文已存在", () => {
  for (const action of ["message", "draft"])
    for (const state of [initialState(), stateWithSolution()]) {
      const next = applyModelResult(
        state,
        result([
          {
            section: "technicalSolution",
            content: polished,
            reason: "AI 生成",
          },
        ]),
        command(action),
      );
      assert.equal(
        next.sections.technicalSolution,
        state.sections.technicalSolution,
      );
      assert.equal(next.suggestions.length, 0);
    }
});

test("合法语言优化只成为待确认建议，新增技术内容不会进入正文或建议", () => {
  const state = stateWithSolution();
  const accepted = applyModelResult(
    state,
    result([
      { section: "technicalSolution", content: polished, reason: "优化" },
    ]),
    command("revise", { section: "technicalSolution" }),
  );
  assert.equal(accepted.sections.technicalSolution, original);
  assert.equal(accepted.suggestions[0].content, polished);
  const rejected = applyModelResult(
    state,
    result([
      {
        section: "technicalSolution",
        content: polished + "采用新算法预测温度。",
        reason: "优化",
      },
    ]),
    command("revise", { section: "technicalSolution" }),
  );
  assert.equal(rejected.sections.technicalSolution, original);
  assert.equal(rejected.suggestions.length, 0);
});

test("专业短句按本轮完整度决定是否展示建议，保留原文、上次成功结果和其他章节建议", () => {
  const { inspectSolutionInput } = require("../../src/modules/disclosure/domain/technical-solution-policy.ts");
  const text = "棘爪啮合。然后，卷筒止转。";
  for (const value of [text, "CAN", "石墨烯分散于环氧树脂中，经真空脱泡后浇注固化。"])
    assert.equal(inspectSolutionInput(value).ready, true);
  const state = stateWithSolution(text);
  const draft = { section: "techBackground", reason: "背景建议", content: "既有方案依靠摩擦力止转。" };
  state.suggestions.push(draft);
  const patch = { section: "technicalSolution", reason: "衔接", content: text.replace("然后", "随后") };
  const run = (base, level, issues = [], content = patch.content) =>
    stateSchema.parse(applyModelResult(base, {
      ...result([{ ...patch, content }]), issues,
      solutionCompleteness: level && { level, reason: "啮合关系", missingItems: level === "complete" ? [] : ["哪些部件啮合？"] },
    }, command("optimize-solution", { solutionScope: "text" })));
  for (const level of ["partial", "complete", "vague"]) {
    const next = run(state, level);
    assert.equal(next.problemDetection.completeness.level, level);
    assert.equal(next.suggestions.length, level === "vague" ? 1 : 2);
    assert.deepEqual(next.suggestions[0], draft);
    assert.deepEqual(next.sections, state.sections);
    assert.equal(getUserTechnicalSolution(next), text);
  }
  const previous = run(state, "vague");
  const failed = run(previous, undefined, [{ section: "technicalSolution", severity: "warning", message: "问题检测工具暂未完成，HTTP 500" }]);
  assert.deepEqual(failed.problemDetection, previous.problemDetection);
  assert.ok(failed.solutionDetectionFailure);
  assert.equal(failed.suggestions[1].content, patch.content);
  assert.equal(run(failed, "partial").solutionDetectionFailure, undefined);
  assert.deepEqual(run(state, "complete", [], text + "增加制动电机。").suggestions, [draft]);
});

test("核心方案复检即使返回其他章节的逐字引文，也不写入其他章节或替换其审查记录", () => {
  const state = stateWithSolution();
  const quote = "原有设备采用齿轮传动。";
  state.sources.push({ id: "doc", label: "用户材料", text: quote });
  state.backgroundProblemDetection = { text: quote, issues: ["待核实的背景问题"] };
  state.questions = ["现有设备采用哪种传动方式？"];
  state.suggestions = [{ section: "protectionPoints", content: "调速方式", reason: "已有建议" }];
  const output = {
    ...result([
      { section: "techBackground", content: quote, sourceQuotes: [{ sourceId: "doc", quote }], reason: "材料提取" },
      { section: "inventionName", content: "不应写入的名称", reason: "生成名称" },
      { section: "beneficialEffects", content: "不应出现的效果", reason: "优化效果" },
      { section: "technicalSolution", content: polished, reason: "润色" },
    ]),
    backgroundProblemDetection: { text: "", issues: [] },
    issues: [{ section: "techBackground", severity: "warning", message: "来自其他章节" }],
  };
  for (const solutionScope of ["text", "all"]) {
    const next = stateSchema.parse(applyModelResult(state, output, command("optimize-solution", { solutionScope })));
    for (const key of ["sections", "sources", "questions", "backgroundProblemDetection", "lockedSections"])
      assert.deepEqual(next[key], state[key]);
    assert.equal(next.issues.some(item => item.message === "来自其他章节"), false);
    assert.deepEqual(next.suggestions.filter(item => item.section !== "technicalSolution"), state.suggestions);
    assert.equal(next.suggestions.at(-1).content, polished);
  }
});

test("其他章节优化即使返回可定位的不同方案引文也不能覆盖已导入的技术方案", () => {
  const state = stateWithChapters();
  const alternate = original.replace("水泵", "风扇");
  state.sources = state.sources.filter(item => item.label !== "用户编辑：technicalSolution");
  state.sources.push({ id: "file", label: "说明书.docx", text: original + "\n" + alternate });
  state.technicalSolutionQuotes = [{ sourceId: "file", quote: original }];
  state.solutionBlocks = [{ id: "imported", content: original }];
  const patch = { section: "beneficialEffects", content: "根据温差调节水泵转速，有助于改善模组温控。", reason: "优化" };
  const response = applyModelResult(state, {
    ...result([patch]), technicalSolutionQuotes: [{ sourceId: "file", quote: alternate }],
  }, command("revise", { section: "beneficialEffects" }));
  assert.equal(response.sections.technicalSolution, original);
  assert.deepEqual(response.technicalSolutionQuotes, state.technicalSolutionQuotes);
  assert.deepEqual(response.solutionBlocks, state.solutionBlocks);
  assert.ok(response.suggestions.some(item => item.content === patch.content));
});

test("主智能体仅编排工具，缺少用户方案时停止，正文全部来自工具返回", async () => {
  const calls = [];
  let receivedImageAssets;
  let primaryCalls = 0;
  const assessments = [];
  const chapterReview = loadMocked("../../src/modules/disclosure/server/chapter-review.ts", {
    "./services/problem-detection/service": {
      assessSolutionCompleteness: async text => {
        assessments.push(text);
        if (text === "评估超时") throw new Error("timeout");
        return text === "提升效率"
          ? { level: "vague", reason: "只有效果。", missingItems: ["采用了什么做法？"] }
          : { level: "complete", reason: "已说明具体做法。", missingItems: [] };
      },
    },
  });
  const tools = loadMocked("../../src/modules/disclosure/server/tools/disclosure-tools.ts", {
    "../chapter-review": chapterReview,
    "@mastra/core/tools": {
      createTool(options) {
        return options;
      },
    },
    "../service-adapter": {
      async runDisclosureFeature(feature, input) {
        calls.push(feature);
        if (feature === "images") receivedImageAssets = input.imageAssets;
        const next = structuredClone(input.result);
        if (input.command.action === "optimize-solution" && input.state.solutionBlocks?.length === 40) {
          if (feature === "polish")
            next.issues = input.state.solutionBlocks.map(block => ({
              section: "technicalSolution", severity: "warning", message: block.id + " 语言优化未完成",
            }));
          if (feature === "problems")
            next.issues.push({ section: "technicalSolution", severity: "warning", message: "问题检测工具暂未完成：请重试。" });
        }
        if (feature === "materials") {
          const source = input.state.sources.find(
            (source) => source.text === original,
          );
          if (source)
            next.technicalSolutionQuotes = [
              { sourceId: source.id, quote: source.text },
            ];
        }
        if (feature === "materials")
          next.patches.push(
            {
              section: "inventionName",
              content: "电池热管理",
              reason: "工具提取",
            },
            {
              section: "technicalField",
              content: "电池冷却",
              reason: "工具提取",
            },
          );
        if (feature === "background")
          next.patches.push({
            section: "techBackground",
            content: "背景工具输出",
            reason: "工具返回",
          });
        if (feature === "benefits" || feature === "protection") {
          assert.equal(next.chapterReview.completeness.level, "complete");
          if (input.command.action === "draft") assert.ok(
            next.patches.some(
              (patch) =>
                patch.section === "techBackground" &&
                patch.content === "背景工具输出",
            ),
            "后续工具必须收到背景工具结果",
          );
          next.patches.push({
            section:
              feature === "benefits" ? "beneficialEffects" : "protectionPoints",
            content: "对应工具输出",
            reason: "工具返回",
          });
        }
        next.reply = "工具返回的状态";
        return next;
      },
    },
  });
  const agent = loadMocked("../../src/modules/disclosure/server/agents/disclosure-agent.ts", {
    "@mastra/core/agent": {
      Agent: class {
        constructor(options) {
          Object.assign(this, options);
        }
        generate() {
          primaryCalls++;
          throw new Error("主智能体禁止生成正文");
        }
      },
    },
    "../../../../infrastructure/ai/model": { patentAgentModel: {} },
    "../../tools/disclosure-tools": tools,
  });
  const steps = {};
  const chain = {
    then() {
      return this;
    },
    commit() {
      return this;
    },
  };
  loadMocked("../../src/modules/disclosure/server/workflows/disclosure-workflow.ts", {
    "@mastra/core/workflows": {
      createStep(options) {
        steps[options.id] = options;
        return options;
      },
      createWorkflow() {
        return chain;
      },
    },
    "@mastra/core/tools": { noopObserve: {} },
    "../agents/disclosure-agent": agent,
    "../../tools/disclosure-tools": tools,
  });
  const run = async (state, cmd) => {
    const planned = await steps["plan-disclosure-tools"].execute({
      inputData: { state, command: cmd },
    });
    const executed = await steps["execute-disclosure-tools"].execute({
      inputData: planned,
    });
    return steps["validate-disclosure-tool-results"].execute({
      inputData: executed,
    });
  };
  for (const state of [initialState(), stateWithSolution("提升效率")]) {
    const response = await run(state, command("draft"));
    assert.equal(
      response.sections.technicalSolution,
      state.sections.technicalSolution,
    );
    assert.match(response.messages.at(-1).text, /未找到|补充具体做法/);
  }
  assert.deepEqual(calls, ["materials", "materials"]);
  calls.length = 0;
  const response = await run(stateWithSolution(), command("draft"));
  assert.deepEqual(calls, [
    "materials",
    "background",
    "benefits",
    "protection",
    "problems",
  ]);
  assert.equal(primaryCalls, 0);
  assert.equal(response.sections.technicalSolution, original);
  assert.equal(response.sections.techBackground, "");
  const userDraft = stateWithChapters();
  const optimizedChapters = await run(userDraft, command("draft"));
  assert.equal(
    optimizedChapters.sections.techBackground,
    userDraft.sections.techBackground,
  );
  assert.ok(
    optimizedChapters.suggestions.some(
      (patch) =>
        patch.section === "techBackground" && patch.content === "背景工具输出",
    ),
  );
  const submitted = initialState();
  submitted.sources.push({
    id: "uploaded",
    label: "用户文档.docx",
    text: original,
  });
  const extracted = await run(submitted, command("draft"));
  assert.equal(extracted.sections.technicalSolution, original);
  assert.equal(getUserTechnicalSolution(extracted), original);
  assert.deepEqual(
    agent.planDisclosureTools(
      command("revise", { section: "technicalSolution" }),
    ).tools,
    ["polishDisclosureSolutionTool"],
  );
  assert.deepEqual(
    agent.planDisclosureTools(
      command("revise", { section: "beneficialEffects" }),
    ).tools,
    ["generateDisclosureBenefitsTool"],
  );
  assert.deepEqual(agent.planDisclosureTools(command("check")).tools, [
    "detectDisclosureProblemsTool",
  ]);
  assert.deepEqual(agent.planDisclosureTools(command("check-solution")), {
    requiresSolution: false,
    tools: ["detectDisclosureProblemsTool", "checkDisclosureImagesTool"],
  });
  assert.deepEqual(agent.planDisclosureTools(command("generate-background")), {
    requiresSolution: false,
    tools: ["generateDisclosureBackgroundTool"],
  });
  assert.deepEqual(
    agent.planDisclosureTools(command("generate-benefits")).tools,
    ["generateDisclosureBenefitsTool", "generateDisclosureProtectionTool"],
  );
  assert.deepEqual(
    agent.planDisclosureTools(command("optimize-solution", { solutionScope: "text" })).tools,
    ["polishDisclosureSolutionTool", "detectDisclosureProblemsTool"],
  );
  assert.deepEqual(
    agent.planDisclosureTools(command("optimize-solution")).tools,
    [
      "polishDisclosureSolutionTool",
      "detectDisclosureProblemsTool",
      "checkDisclosureImagesTool",
      "explainDisclosureTermsTool",
    ],
  );
  assert.deepEqual(agent.planDisclosureTools(command("save-step")).tools, []);
  calls.length = 0;
  await run(stateWithSolution("提升效率"), command("check-solution"));
  assert.deepEqual(calls, ["problems", "images"]);
  calls.length = 0;
  await run(stateWithSolution("提升效率"), command("optimize-solution"));
  assert.deepEqual(
    calls,
    ["polish", "problems", "images", "terms"],
    "优化或核心方案警告不应截断检测工具链",
  );
  const multi = stateWithSolution();
  multi.solutionBlocks = Array.from({ length: 40 }, (_, index) => ({ id: "block" + index, content: original }));
  multi.sections.technicalSolution = multi.sources[0].text = multi.solutionBlocks.map(block => block.content).join("\n");
  multi.problemDetection = {
    sections: { ...multi.sections },
    issues: [{ section: "technicalSolution", severity: "warning", message: "方案问题检测：上次提出的问题" }],
  };
  const failed = await run(multi, command("optimize-solution"));
  assert.deepEqual(failed.problemDetection, multi.problemDetection);
  assert.ok(failed.issues.some(item => item.message.startsWith("问题检测工具暂未完成")));
  const imageInput = [
    { id: crypto.randomUUID(), mime: "image/png", base64: "test" },
  ];
  const plannedImages = await steps["plan-disclosure-tools"].execute({
    inputData: {
      state: initialState(),
      command: command("check-images"),
      imageAssets: imageInput,
    },
  });
  assert.deepEqual(plannedImages.imageAssets, imageInput);
  await steps["execute-disclosure-tools"].execute({ inputData: plannedImages });
  assert.deepEqual(receivedImageAssets, imageInput);
  assessments.length = calls.length = 0;
  const short = "棘爪与棘轮啮合，限制卷筒反转。";
  const both = await run(stateWithSolution(short), command("generate-benefits"));
  assert.deepEqual(calls, ["benefits", "protection"]);
  assert.deepEqual(assessments, [short]);
  assert.equal(both.suggestions.length, 2);
  for (const section of ["beneficialEffects", "protectionPoints"]) {
    const one = await run(both, command("revise", { section }));
    assert.equal(one.suggestions.length, 2);
  }
  assert.deepEqual(calls, ["benefits", "protection", "benefits", "protection"]);
  assert.deepEqual(assessments, [short]);
  calls.length = 0;
  const vague = await run(stateWithSolution("提升效率"), command("generate-benefits"));
  await run(vague, command("revise", { section: "beneficialEffects" }));
  const timeout = await run(stateWithSolution("评估超时"), command("generate-benefits"));
  assert.match(timeout.messages.at(-1).text, /超时.*重试/);
  assert.deepEqual(calls, []);
  assert.deepEqual(assessments, [short, "提升效率", "评估超时"]);
  await run(stateWithSolution(short), command("generate-background"));
  assert.deepEqual(calls, ["background"]);
  assert.equal(assessments.length, 3);
});

test("五步保存允许短方案及图片警告继续，返回修改只保留既有章节", () => {
  const {
    saveDisclosureWritingStep,
    missingWritingFields,
  } = require("../../src/modules/disclosure/domain/writing-flow.ts");
  let state = initialState();
  assert.throws(
    () =>
      saveDisclosureWritingStep(
        state,
        command("save-step", { writingStep: 1 }),
      ),
    /必填/,
  );
  state = saveDisclosureWritingStep(
    state,
    command("save-step", {
      sections: {
        inventionName: "电池冷却",
        contactPerson: "张三",
        technicalField: "热管理",
        applicationType: "发明",
      },
      writingStep: 1,
    }),
  );
  assert.equal(state.sections.technicalSolution, "");
  state = saveDisclosureWritingStep(
    state,
    command("save-step", {
      sections: { techBackground: "现有技术背景" },
      writingStep: 2,
    }),
  );
  state.issues.push({
    section: "technicalSolution",
    severity: "warning",
    message: "图片格式有问题",
  });
  state = saveDisclosureWritingStep(
    state,
    command("save-step", {
      solutionBlocks: [{ id: "a", content: "提升效率" }],
      writingStep: 3,
    }),
  );
  assert.equal(state.writingStep, 3);
  assert.equal(
    inspectTechnicalSolution(getUserTechnicalSolution(state)).ready,
    false,
  );
  state = saveDisclosureWritingStep(
    state,
    command("save-step", {
      sections: {
        beneficialEffects: "人工确认的效果",
        protectionPoints: "人工确认的保护点",
      },
      writingStep: 4,
    }),
  );
  assert.deepEqual(missingWritingFields(state, 4), []);
  state = saveDisclosureWritingStep(
    state,
    command("save-step", {
      solutionBlocks: [{ id: "a", content: original }],
      writingStep: 1,
    }),
  );
  assert.equal(state.sections.beneficialEffects, "人工确认的效果");
  assert.equal(state.sections.protectionPoints, "人工确认的保护点");
  assert.ok(state.generatedSections.includes("beneficialEffects"));
  assert.equal(getUserTechnicalSolution(state), original);
});

test("草稿比较忽略数据库返回的对象字段顺序，仍识别内容和分栏顺序变化", () => {
  const {
    writingDraftKey,
  } = require("../../src/modules/disclosure/domain/writing-flow.ts");
  const draft = {
    sections: {
      inventionName: "测试装置",
      contactPerson: "用户",
      technicalField: "温控",
    },
    solutionBlocks: [
      { id: "a", content: "采样温度" },
      { id: "b", content: "调节泵速" },
    ],
    keywords: [{ term: "温度", definition: "测量值" }],
    writingStep: 2,
  };
  const returned = {
    writingStep: 2,
    keywords: [{ definition: "测量值", term: "温度" }],
    solutionBlocks: [
      { content: "采样温度", id: "a" },
      { content: "调节泵速", id: "b" },
    ],
    sections: {
      contactPerson: "用户",
      technicalField: "温控",
      inventionName: "测试装置",
    },
  };
  assert.equal(writingDraftKey(draft), writingDraftKey(returned));
  assert.notEqual(
    writingDraftKey(draft),
    writingDraftKey({
      ...returned,
      sections: { ...returned.sections, contactPerson: "另一用户" },
    }),
  );
  assert.notEqual(
    writingDraftKey(draft),
    writingDraftKey({
      ...returned,
      solutionBlocks: [...returned.solutionBlocks].reverse(),
    }),
  );
});

test("连续保存方案只保留当前编辑来源，旧原稿不被修改，也不会累积超限", () => {
  const {
    saveDisclosureWritingStep,
  } = require("../../src/modules/disclosure/domain/writing-flow.ts");
  const { stateSchema } = require("../../src/modules/disclosure/contracts.ts");
  let state = initialState();
  state.sources.push({ id: "file", label: "原始材料.docx", text: original });
  const first = saveDisclosureWritingStep(
    state,
    command("save-step", {
      solutionBlocks: [{ id: "solution", content: original }],
    }),
  );
  state = first;
  for (let index = 0; index < 180; index++) {
    state = saveDisclosureWritingStep(
      state,
      command("save-step", {
        solutionBlocks: [
          { id: "solution", content: `${original}\n修改记录${index}。` },
        ],
      }),
    );
    stateSchema.parse(state);
  }
  assert.equal(state.sources.length, 2);
  assert.equal(state.sources[0].id, "file");
  assert.equal(getUserTechnicalSolution(state), `${original}\n修改记录179。`);
  assert.equal(first.sections.technicalSolution, original);
  assert.equal(first.sources.at(-1).text, original);
});

test("保存时保留旧编辑来源中仍被事实和方案引文引用的内容", () => {
  const {
    saveDisclosureWritingStep,
  } = require("../../src/modules/disclosure/domain/writing-flow.ts");
  const state = stateWithSolution();
  state.facts.push({
    sourceId: "user-original",
    text: "用户方案",
    quote: original,
    category: "技术手段",
  });
  state.technicalSolutionQuotes = [
    { sourceId: "user-original", quote: original },
  ];
  const next = saveDisclosureWritingStep(
    state,
    command("save-step", {
      solutionBlocks: [{ id: "solution", content: polished }],
    }),
  );
  assert.equal(
    next.sources.find((source) => source.id === "user-original").text,
    original,
  );
  assert.equal(getUserTechnicalSolution(next), polished);
});

test("图片检测与术语服务结果独立保存，不注入技术方案；优化分栏必须与正文一致", () => {
  const state = stateWithSolution();
  const imageId = crypto.randomUUID();
  state.images.push({
    id: imageId,
    name: "图.png",
    caption: "图1",
    detection: "pending",
    reason: "待检测",
  });
  const output = result([
    {
      section: "technicalSolution",
      content: polished,
      reason: "语言优化",
      solutionBlocks: [{ id: "a", content: "新增技术" }],
    },
  ]);
  output.keywords = [{ term: "温度传感器", definition: "测量温度的器件" }];
  output.imageChecks = [
    {
      id: imageId,
      detection: "warning",
      reason: "图片非白底",
      review: {
        status: "warning",
        summary: "请复核图注",
        detectedLabels: [],
        issues: ["图注缺失"],
      },
    },
  ];
  const next = applyModelResult(state, output, command("optimize-solution"));
  assert.equal(next.sections.technicalSolution, original);
  assert.equal(next.suggestions.length, 0);
  assert.equal(next.keywords[0].term, "温度传感器");
  assert.equal(next.images[0].detection, "warning");
  assert.ok(next.issues.some((issue) => issue.message.includes("非白底")));
});

test("提交材料后只复制可核验的方案原文，不要求另填表单", () => {
  const state = initialState();
  state.solutionBlocks = [{ id: "solution", content: "" }];
  state.sources = [
    {
      id: "file",
      label: "方案.docx",
      text: `背景资料\n${original}\n联系人信息`,
    },
  ];
  const extracted = result();
  extracted.technicalSolutionQuotes = [{ sourceId: "file", quote: original }];
  const next = applyModelResult(state, extracted, command("message"));
  assert.equal(next.sections.technicalSolution, original);
  assert.equal(next.solutionBlocks[0].content, original);
  assert.equal(getUserTechnicalSolution(next), original);
  assert.equal(state.sections.technicalSolution, "");
});

test("伪造、乱序或无来源的方案引文不能写入正文", () => {
  const state = initialState();
  state.sources = [
    { id: "first", label: "用户输入", text: original },
    {
      id: "second",
      label: "补充输入",
      text: "控制器读取温差数据并调节水泵转速。",
    },
  ];
  for (const quotes of [
    [{ sourceId: "first", quote: original + "增加新算法。" }],
    [{ sourceId: "missing", quote: original }],
    [
      { sourceId: "second", quote: state.sources[1].text },
      { sourceId: "first", quote: original },
    ],
  ]) {
    const output = result();
    output.technicalSolutionQuotes = quotes;
    const next = applyModelResult(state, output, command("message"));
    assert.equal(next.sections.technicalSolution, "");
    assert.match(next.messages.at(-1).text, /未找到核心技术方案/);
  }
});

test("用户手动清空方案后，只允许新提交的原文恢复方案", () => {
  const state = stateWithSolution();
  state.sources.push({
    id: "clear",
    label: "用户编辑：technicalSolution",
    text: "",
  });
  state.sections.technicalSolution = "";
  const old = result();
  old.technicalSolutionQuotes = [
    { sourceId: "user-original", quote: original },
  ];
  assert.equal(
    getUserTechnicalSolution(applyExtractedUserSolution(state, old)),
    "",
  );
  state.sources.push({ id: "new-input", label: "用户补充", text: original });
  const fresh = result();
  fresh.technicalSolutionQuotes = [{ sourceId: "new-input", quote: original }];
  assert.equal(
    getUserTechnicalSolution(applyExtractedUserSolution(state, fresh)),
    original,
  );
});

test("服务适配器只把用户原文传入下游，忽略主智能体伪造的方案", async () => {
  const inputs = [];
  let optimizationCalls = 0;
  const { enrichDisclosureWithServices } = loadMocked(
    "../../src/modules/disclosure/server/service-adapter.ts",
    {
      "@/modules/disclosure/server/services/material-organization/service": {
        async organizeDisclosureMaterials() {
          return result();
        },
      },
      "@/modules/disclosure/server/services/explanation-of-keywords/service": {
        generateKeywordsExplanation: async () => ({ keywords: [] }),
      },
      "@/modules/disclosure/server/services/image-detection/service": {
        detectImageProperties: async () => ({
          isWhiteBackground: true,
          isBlackLines: true,
          isLineDrawing: true,
          reason: "格式通过",
          review: {
            status: "passed",
            summary: "图文通过",
            detectedLabels: [],
            issues: [],
          },
        }),
      },
      "@/modules/disclosure/server/services/background-generation/service": {
        async generateBackground() {
          return { content: "技术背景" };
        },
      },
      "@/modules/disclosure/server/services/beneficial-effect-generation/service": {
        async generateBeneficialEffects(input) {
          inputs.push(input.technicalSolution);
          return { content: "定性效果" };
        },
      },
      "@/modules/disclosure/server/services/pre-protection-point-generation/service": {
        async generateProtectionPoints(input) {
          inputs.push(input.technicalSolution);
          return { content: "保护特征" };
        },
      },
      "@/modules/disclosure/server/services/problem-detection/service": {
        async analyzeDisclosureProblems(input) {
          inputs.push(input.technicalSolution);
          return { text: "" };
        },
      },
      "@/modules/disclosure/server/services/proposal-text-optimization/service": {
        async optimizeProposalText(input) {
          optimizationCalls++;
          inputs.push(input.text);
          return polished;
        },
      },
    },
  );
  const state = stateWithChapters();
  state.sections.inventionName = "电池热管理";
  state.sections.technicalField = "电池冷却";
  const enriched = await enrichDisclosureWithServices({
    state,
    command: command("draft"),
    drafting: true,
    result: result([
      { section: "technicalSolution", content: "新增方案", reason: "编造" },
    ]),
  });
  assert.deepEqual(inputs, [original, original, original]);
  assert.equal(optimizationCalls, 0);
  assert.ok(
    enriched.patches.every((patch) => patch.section !== "technicalSolution"),
  );
  await enrichDisclosureWithServices({
    state,
    command: command("revise", { section: "technicalSolution" }),
    drafting: false,
    result: result([
      { section: "technicalSolution", content: "新增方案", reason: "编造" },
    ]),
  });
  assert.equal(optimizationCalls, 1);
  assert.ok(inputs.every((input) => input === original));
});

test("分步服务：章节需用户原稿和方案，仅显式优化；分栏、术语和图片检测调用独立服务", async () => {
  const calls = [];
  let failImages = false;
  let benefitsSuggestion = { content: "定性效果" };
  const materialWarning = {
    section: "technicalSolution",
    severity: "warning",
    message: "部分材料的语义提取未完成，已保留原文。",
  };
  const { runDisclosureFeature } = loadMocked(
    "../../src/modules/disclosure/server/service-adapter.ts",
    {
      "@/modules/disclosure/server/services/material-organization/service": {
        organizeDisclosureMaterials: async () => ({
          ...result(),
          issues: [materialWarning],
        }),
      },
      "@/modules/disclosure/server/services/background-generation/service": {
        generateBackground: async (input) => {
          calls.push(["background", input]);
          return {
            content: "现有冷却系统通过固定泵速供给冷却液，难以按模组温差调整流量。",
            optimizationBasis: [{
              source: "draft", quote: input.userDraft, revisedQuote: "通过固定泵速供给冷却液", reason: "归纳原稿的背景说明。",
            }],
            optimizationReviewNotes: [{
              quote: "难以按模组温差调整流量",
              reason: "可进一步说明流量无法随模组温差调整时的技术后果。",
            }],
          };
        },
      },
      "@/modules/disclosure/server/services/beneficial-effect-generation/service": {
        generateBeneficialEffects: async (input) => {
          calls.push(["benefits", input]);
          return benefitsSuggestion;
        },
      },
      "@/modules/disclosure/server/services/pre-protection-point-generation/service": {
        generateProtectionPoints: async (input) => {
          calls.push(["protection", input]);
          return { content: "保护点" };
        },
      },
      "@/modules/disclosure/server/services/proposal-text-optimization/service": {
        optimizeProposalText: async (input) => {
          calls.push(["polish", input]);
          return input.text.replace(/进行/g, "").replace("然后", "随后");
        },
      },
      "@/modules/disclosure/server/services/problem-detection/service": {
        analyzeDisclosureProblems: async (input) => { calls.push(["problems", input]); return { text: "方案较简短，请核实实施细节。" }; },
        detectBackgroundProblems: async (text, technicalSolution) => {
          calls.push(["background-problems", text, technicalSolution]);
          return "1. 请说明原稿所指的现有温控方法及其限制。";
        },
      },
      "@/modules/disclosure/server/services/explanation-of-keywords/service": {
        generateKeywordsExplanation: async (input) => {
          calls.push(["terms", input]);
          return {
            keywords: [
              { term: "温度传感器", explanation: "测温器件" },
              { term: "虚构部件", explanation: "不应保留" },
              { term: "AI", explanation: "不应采用的自动释义" },
              { term: "NTC", explanation: "在本方案中用于辅助控制。" },
              { term: "APP", explanation: "通用词不提取" },
              { term: "GPU", explanation: "不在原文" },
            ],
          };
        },
      },
      "@/modules/disclosure/server/services/image-detection/service": {
        detectImageProperties: async (input) => {
          calls.push(["images", input]);
          if (failImages) throw new Error("offline");
          return {
            isWhiteBackground: false,
            isBlackLines: true,
            isLineDrawing: true,
            reason: "背景不是白色",
            review: {
              status: "warning",
              summary: "图注不全",
              detectedLabels: [],
              issues: ["请补充图注"],
            },
          };
        },
      },
    },
  );
  const basic = initialState();
  basic.sections.inventionName = "电池冷却系统";
  basic.sections.technicalField = "热管理";
  const bg = await runDisclosureFeature("background", {
    state: basic,
    command: command("generate-background"),
    result: result(),
  });
  assert.equal(bg.patches.length, 1);
  assert.equal(calls.filter(([name]) => name === "background").length, 1);
  assert.equal(calls.find(([name]) => name === "background")[1].technicalSolution, "");
  calls.length = 0;
  basic.sections.technicalSolution = original;
  basic.sections.techBackground = "用户确认的背景";
  basic.sources = ["technicalSolution", "techBackground"].map((section) => ({
    id: section,
    label: `用户编辑：${section}`,
    text: basic.sections[section],
  }));
  const reviewed = await runDisclosureFeature("background", {
    state: basic,
    command: command("generate-background"),
    result: result(),
  });
  assert.equal(calls.filter(([name]) => name === "background").length, 1);
  assert.equal(calls.find(([name]) => name === "background-problems"),undefined);
  assert.equal(calls.find(([name]) => name === "background")[1].backgroundFindings,undefined);
  assert.equal(reviewed.backgroundProblemDetection,undefined);
  const backgroundState = applyModelResult(basic, reviewed, command("generate-background"));
  assert.deepEqual(backgroundState.backgroundProblemDetection, reviewed.backgroundProblemDetection);
  assert.equal(backgroundState.sections.techBackground, basic.sections.techBackground);
  const savedSuggestion = stateSchema.parse(JSON.parse(JSON.stringify(backgroundState))).suggestions[0];
  assert.equal(savedSuggestion.content, "现有冷却系统通过固定泵速供给冷却液，难以按模组温差调整流量。");
  assert.ok(savedSuggestion.optimizationBasis.length);
  assert.deepEqual(savedSuggestion.optimizationBasis, reviewed.patches[0].optimizationBasis);
  assert.deepEqual(savedSuggestion.optimizationReviewNotes, [{
    quote: "难以按模组温差调整流量",
    reason: "可进一步说明流量无法随模组温差调整时的技术后果。",
  }]);
  const state = stateWithChapters();
  for (const feature of ["benefits", "protection"])
    await runDisclosureFeature(feature, {
      state,
      command: command("generate-benefits"),
      result: result(),
    });
  assert.equal(
    calls.filter(([name]) => ["benefits", "protection"].includes(name)).length,
    2,
  );
  const effects = "紧密配合的结构有效避免顶针在顶出时与透镜表面发生刚性接触，消除顶针印痕对透镜外观的破坏，同时保障透镜光学曲面的平整度。气路形成气膜，配合顶针的柔性顶出作用力，进而保证光线传输路径的准确性，显著提高产品良品率。";
  const effectsState = stateWithChapters();
  effectsState.sections.beneficialEffects = effects;
  effectsState.sources.find(source => source.id === "beneficialEffects").text = effects;
  benefitsSuggestion = {
    content: effects.replace("有效避免", "可避免").replace("消除", "减少")
      .replace("保障", "有助于保障").replace("柔性", "").replace("保证", "有助于保证")
      .replace("显著提高", "提高"),
  };
  const optimizeEffects = () => runDisclosureFeature("benefits", {
    state: effectsState,
    command: command("revise", { section: "beneficialEffects" }),
    result: result(),
  });
  const cosmetic = await optimizeEffects();
  assert.deepEqual(cosmetic.patches, []);
  assert.match(cosmetic.reply, /无需修改/);
  benefitsSuggestion.optimizationReviewNotes = [{
    quote: "气路形成气膜",
    reason: "请说明气膜对透镜脱模阻力的作用。",
  }];
  const cosmeticWithNote = await optimizeEffects();
  assert.deepEqual(cosmeticWithNote.patches, []);
  assert.equal(cosmeticWithNote.issues[0].message, benefitsSuggestion.optimizationReviewNotes[0].reason);
  benefitsSuggestion = {
    content: effects.replace("气路形成气膜，配合顶针的柔性顶出作用力",
      "气路向型腔送气以破除透镜与动模之间的真空吸附，形成气膜以降低顶针的顶出阻力"),
  };
  const substantive = await optimizeEffects();
  assert.match(substantive.patches[0].content, /形成气膜以降低顶针的顶出阻力/);
  assert.equal(effectsState.sections.beneficialEffects, effects);

  state.solutionBlocks = [
    { id: "a", content: original.split("。")[0] + "。" },
    { id: "b", content: "温差大于5摄氏度时设置80%占空比，AI、NTC辅助控制，通过APP查看。" },
  ];
  state.sections.technicalSolution = state.solutionBlocks
    .map((block) => block.content)
    .join("\n");
  state.sources.find(
    (source) => source.label === "用户编辑：technicalSolution",
  ).text = state.sections.technicalSolution;
  let optimized = await runDisclosureFeature("polish", {
    state,
    command: command("optimize-solution", { blockId: "a" }),
    result: result(),
  });
  assert.equal(calls.filter(([name]) => name === "polish").length, 1);
  assert.equal(calls.find(([name]) => name === "polish")[1].followingText, state.solutionBlocks[1].content);
  assert.equal(optimized.patches.length, 0);
  assert.match(optimized.reply, /内容较完善，无需修改/);
  const transitionDraft = structuredClone(state);
  transitionDraft.solutionBlocks[0].content += "然后，读取水泵反馈信号。";
  transitionDraft.sections.technicalSolution = transitionDraft.solutionBlocks.map(block => block.content).join("\n");
  transitionDraft.sources.find(source => source.label === "用户编辑：technicalSolution").text = transitionDraft.sections.technicalSolution;
  const transitionReview = await runDisclosureFeature("polish", {
    state: transitionDraft, command: command("optimize-solution", { blockId: "a" }), result: result(),
  });
  assert.match(transitionReview.patches[0].solutionBlocks[0].content, /随后，读取水泵反馈信号/);
  assert.equal(transitionReview.patches[0].solutionBlocks[1].content, transitionDraft.solutionBlocks[1].content);
  optimized = await runDisclosureFeature("terms", {
    state: { ...state, keywords: [{ term: "已有术语", definition: "工程师填写" }, { term: "CNN", definition: "" }, { term: "RNN", definition: "" }] },
    command: command("optimize-solution"),
    result: optimized,
  });
  assert.deepEqual(optimized.keywords, [
    { term: "已有术语", definition: "工程师填写" },
    { term: "CNN", definition: "" },
    { term: "RNN", definition: "" },
    { term: "NTC", definition: "在本方案中用于辅助控制。" },
  ]);
  const manualState = {
    ...state,
    keywords: [{ term: "NTC", definition: "工程师核对的含义" }, { term: "AI", definition: "" }],
    suggestions: [savedSuggestion],
  };
  const extract = command("explain-terms");
  const terms = await runDisclosureFeature("terms", { state: manualState, command: extract, result: result() });
  assert.equal(calls.findLast(([name]) => name === "terms")[1].includeTechnicalTerms, true);
  assert.deepEqual(terms.keywords, [...manualState.keywords, { term: "温度传感器", definition: "测温器件" }]);
  assert.match(terms.reply, /已填入参考释义/);
  const manualBlank = { ...manualState, keywords: [...manualState.keywords, { term: "温度传感器", definition: "" }] };
  const preserved = await runDisclosureFeature("terms", { state: manualBlank, command: extract, result: result() });
  assert.deepEqual(preserved.keywords, manualBlank.keywords);
  const extracted = applyModelResult(manualState, terms, extract);
  assert.match(extracted.messages.at(-1).text, /新增 1 个术语/);
  assert.deepEqual(extracted.suggestions, [savedSuggestion]);
  const repeated = await runDisclosureFeature("terms", { state: extracted, command: extract, result: result() });
  assert.match(repeated.reply, /未找到新的/);
  assert.deepEqual(repeated.keywords, extracted.keywords);
  await runDisclosureFeature("problems", { state, command: command("optimize-solution"), result: result() });
  assert.deepEqual(calls.find(([name]) => name === "problems")[1], { technicalSolution: state.sections.technicalSolution });
  const withTable = structuredClone(state);
  const { updatePastedTables } = require("../../src/modules/disclosure/domain/pasted-tables.ts");
  updatePastedTables(withTable, command("paste-table", {
    section: "technicalSolution",
    tableRows: [["流量阈值", "23 L/min"].map(text => ({ text, rowSpan: 1, columnSpan: 1 }))],
  }));
  await runDisclosureFeature("problems", { state: withTable, command: command("check-solution"), result: result() });
  assert.match(calls.findLast(([name]) => name === "problems")[1].technicalSolution, /流量阈值\t23 L\/min/);
  await runDisclosureFeature("terms", { state: withTable, command: extract, result: result() });
  assert.match(calls.findLast(([name]) => name === "terms")[1].techSolution, /流量阈值\t23 L\/min/);
  assert.equal(withTable.sections.technicalSolution, state.sections.technicalSolution);
  const imageId = crypto.randomUUID();
  state.images.push({
    id: imageId,
    name: "test.png",
    caption: "",
    detection: "pending",
    reason: "待检查",
  });
  const png = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(100, 16);
  png.writeUInt32BE(100, 20);
  const input = {
    state,
    command: command("check-images"),
    result: result(),
    imageAssets: [
      { id: imageId, mime: "image/png", base64: png.toString("base64") },
    ],
  };
  const checked = await runDisclosureFeature("images", input);
  assert.equal(checked.imageChecks[0].detection, "warning");
  assert.equal(checked.imageChecks[0].review.status, "warning");
  failImages = true;
  const failed = await runDisclosureFeature("images", input);
  assert.equal(failed.imageChecks[0].detection, "failed");
  assert.equal(failed.imageChecks[0].review.status, "failed");
  assert.doesNotMatch(failed.imageChecks[0].reason, /offline/);
  const other = { ...state.images[0], id: crypto.randomUUID(), detection: "passed", reason: "上次已通过" };
  const single = command("check-images", { imageId });
  const withOther = { ...state, images: [other, state.images[0]], suggestions: [savedSuggestion] };
  failImages = false;
  const retry = await runDisclosureFeature("images", { ...input, state: withOther, command: single });
  assert.deepEqual(retry.imageChecks.map(check => check.id), [imageId]);
  const rechecked = applyModelResult(withOther, retry, single);
  assert.deepEqual(rechecked.images[0], other);
  assert.equal(rechecked.images[1].review.status, "warning");
  assert.deepEqual(rechecked.suggestions, [savedSuggestion]);
  const organized = await runDisclosureFeature("materials", {
    state,
    command: command("message"),
    result: result(),
  });
  assert.ok(
    organized.issues.some((issue) => issue.message === materialWarning.message),
  );
  assert.equal(
    organized.materialExtractionIssue.message,
    materialWarning.message,
  );
  assert.equal(
    state.sections.technicalSolution,
    state.sources.find(
      (source) => source.label === "用户编辑：technicalSolution",
    ).text,
  );
});

test("普通与流式优化在完整校验之前均不输出新增技术内容", async () => {
  let output = polished,
    calls = 0,
    submitted;
  const service = loadMocked(
    "../../src/modules/disclosure/server/services/proposal-text-optimization/service.ts",
    {
      "@langchain/core/prompts": {
        ChatPromptTemplate: {
          fromTemplate() {
            return {};
          },
        },
      },
      "@langchain/core/runnables": {
        RunnableSequence: {
          from() {
            return {
              async invoke(params) {
                calls++;
                submitted = params;
                return output;
              },
            };
          },
        },
      },
      "@langchain/core/output_parsers": { StringOutputParser: class {} },
      "@langchain/openai": { ChatOpenAI: class {} },
      "@langfuse/langchain": { CallbackHandler: class {} },
      "@/modules/disclosure/domain/technical-solution-policy": require("../../src/modules/disclosure/domain/technical-solution-policy.ts"),
    },
  );
  await assert.rejects(
    service.optimizeProposalText({
      text: "待补充",
      optimizationType: "detailed",
    }),
    /请填写技术方案正文/,
  );
  assert.equal(calls, 0);
  // 基础校验允许短句交给全文检测，模型补写的实现手段仍不得进入输出。
  assert.equal(await service.optimizeProposalText({ text: "提升效率", optimizationType: "standard" }), "提升效率");
  assert.equal(calls, 1);
  assert.equal(
    await service.optimizeProposalText({
      text: original,
      optimizationType: "detailed",
    }),
    polished,
  );
  output = polished + "增加旁通阀控制。";
  const draft = original.replace("。温差", "。\n\n温差");
  const formatted = draft.replace("\n\n", "\n");
  assert.equal(await service.optimizeProposalText({ text: draft, optimizationType: "standard" }), formatted);
  const stream = await service.streamProposalText({ text: draft, optimizationType: "standard" });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(chunks.join(""), formatted);
  const previousText = "控制器判断模组温差超过设定值，输出循环冷却控制信号。";
  const text = "所以，启动水泵。";
  const followingText = "随后，控制器读取水泵运行状态。";
  output = "因此，启动水泵。";
  assert.equal(await service.optimizeProposalText({ text, previousText, followingText, optimizationType: "standard" }), output);
  assert.deepEqual(submitted, { text, previousText, followingText });
  output = "此外，启动水泵。";
  assert.equal(await service.optimizeProposalText({ text, previousText, followingText, optimizationType: "standard" }), text);
});

test("技术方案优化只允许同类衔接词，保留因果、时序和触发条件", () => {
  const { hasMeaningfulOptimization } = require("../../src/modules/disclosure/domain/optimization-value.ts");
  const before = "如果温度超过80℃，控制器开启水泵。然后，采集水泵反馈信号。";
  const after = "若温度超过80℃，控制器开启水泵。随后，采集水泵反馈信号。";
  assert.equal(isTechnicalSolutionPolish(before, after), true);
  assert.equal(hasMeaningfulOptimization(before, after), true);
  assert.equal(hasMeaningfulOptimization("这会使模组温差减小。", "冷却会使模组温差减小。"), true);
  assert.equal(hasMeaningfulOptimization("控制器进行采集。", "控制器采集。"), false);
  for (const invalid of [
    after.replace("若", "只有"),
    after.replace("超过80℃", "低于80℃"),
    after.replace("随后", "同时"),
    after.replace("开启水泵", "不开启水泵"),
  ]) assert.equal(isTechnicalSolutionPolish(before, invalid), false);
});

test("上传新材料重置审查进度，所有栏目预填后工作流也不自动前进", async () => {
  const state = stateWithChapters();
  state.writingStep = 4;
  state.reviewedStep = 4;
  const task = () => ({ state: structuredClone(state), lastOperationId: null });
  let committed;
  const { executeDisclosure } = loadMocked(
    "../../src/modules/disclosure/server/runtime.ts",
    {
      "../../../bootstrap/mastra": {
        mastra: {
          getWorkflow: () => ({
            createRun: async () => ({
              start: async ({ inputData }) => {
                assert.equal(inputData.state.writingStep, 0);
                assert.equal(inputData.state.reviewedStep, 0);
                return { status: "success", result: inputData.state };
              },
            }),
          }),
        },
      },
      "./patent-search": {},
      "./task-service": {
        getDisclosureTask: async () => task(),
        claimDisclosure: async () => task(),
        commitDisclosure: async (_resource, _id, _command, next) => {
          committed = next;
          return { state: next };
        },
        failDisclosure: async () => {},
      },
    },
  );
  await executeDisclosure(
    "user",
    "task",
    command("message", {
      source: { id: "upload", label: "新材料.docx", text: original },
    }),
  );
  assert.equal(committed.writingStep, 0);
  assert.equal(committed.reviewedStep, 0);
  assert.equal(committed.sections.technicalSolution, original);
  assert.equal(
    committed.sections.beneficialEffects,
    state.sections.beneficialEffects,
  );
  assert.equal(state.writingStep, 4, "不修改原版本快照");
});

test("采纳入口拒绝旧建议中的新技术，手工编辑才会记录新用户原文", async () => {
  let stored = stateWithSolution(),
    committed = false;
  const task = () => ({
    id: "test",
    state: structuredClone(stored),
    lastOperationId: null,
  });
  const { executeDisclosure } = loadMocked(
    "../../src/modules/disclosure/server/runtime.ts",
    {
      "../../../bootstrap/mastra": { mastra: {} },
      "./patent-search": {},
      "./task-service": {
        async getDisclosureTask() {
          return task();
        },
        async claimDisclosure() {
          return task();
        },
        async failDisclosure() {},
        async commitDisclosure(resource, id, cmd, state) {
          committed = true;
          stored = state;
          return { state };
        },
      },
    },
  );
  stored.suggestions = [
    {
      section: "technicalSolution",
      content: polished + "增加旁通阀。",
      reason: "旧建议",
    },
  ];
  await assert.rejects(
    executeDisclosure(
      "user",
      "test",
      command("accept", { section: "technicalSolution" }),
    ),
    /不能采用/,
  );
  assert.equal(committed, false);
  stored.suggestions = [
    { section: "technicalSolution", content: polished, reason: "语言优化" },
  ];
  await executeDisclosure(
    "user",
    "test",
    command("accept", { section: "technicalSolution" }),
  );
  assert.equal(stored.sections.technicalSolution, polished);
  assert.equal(getUserTechnicalSolution(stored), original);
  const revised = original + "用户增加旁通阀控制。";
  await executeDisclosure(
    "user",
    "test",
    command("edit", { section: "technicalSolution", content: revised }),
  );
  assert.equal(getUserTechnicalSolution(stored), revised);
  stored = stateWithSolution("棘爪啮合。然后，卷筒止转。");
  const before = stored.sections.technicalSolution;
  const after = before.replace("然后", "随后");
  stored.suggestions = [{ section: "technicalSolution", content: after, reason: "衔接" }];
  await executeDisclosure("user", "test", command("accept", { section: "technicalSolution" }));
  assert.equal(stored.sections.technicalSolution, after);
  assert.equal(getUserTechnicalSolution(stored), before);
});

test("带附表的章节提取后保留正文和各章原表，不生成含标记的伪优化建议", async () => {
  const { createMaterialTableCollector } = require("../../src/modules/disclosure/server/material-table-collector.ts");
  const { extractDisclosureSections } = require("../../src/modules/disclosure/domain/material-sections.ts");
  const { tablesForSection, disclosureTableText } = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
  const { updatePastedTables } = require("../../src/modules/disclosure/domain/pasted-tables.ts");
  const { exportDisclosure } = require("../../src/modules/disclosure/server/export.ts");
  const AdmZip = require("adm-zip");
  const state = stateWithSolution();
  updatePastedTables(state, command("paste-table", {
    section: "beneficialEffects",
    tableRows: [[{ text: "手动粘贴的数据", rowSpan: 1, columnSpan: 1 }]],
  }));
  const collector = createMaterialTableCollector();
  const titles = { techBackground: "技术背景", beneficialEffects: "有益效果", protectionPoints: "技术关键点和欲保护点" };
  const text = Object.values(titles).map(title => {
    const row = [{ column: 1, text: "项目" }, { column: 2, text: title + "数据" }];
    return title + "\n" + title + "原文。\n" + collector.render([row], "");
  }).join("\n");
  state.sources.push({ id: "doc", label: "对照数据.docx", text, tables: collector.tables });
  const result = extractDisclosureSections(state);
  assert.equal(result.patches.length, 3);
  const next = stateSchema.parse(applyModelResult(state, result, command("message")));
  assert.deepEqual(next.suggestions, []);
  for (const [section, title] of Object.entries(titles)) {
    assert.ok(next.sections[section].includes(title + "原文。"));
    assert.doesNotMatch(next.sections[section], /交底书附表-/);
    assert.deepEqual(tablesForSection(next, section).map(disclosureTableText),
      [...(section === "beneficialEffects" ? ["手动粘贴的数据"] : []), "项目\t" + title + "数据"]);
  }
  const document = new AdmZip(await exportDisclosure(next, [], 1)).readAsText("word/document.xml");
  assert.doesNotMatch(document, /交底书附表-/);
  assert.match(document, /技术背景数据[\s\S]*手动粘贴的数据[\s\S]*有益效果数据[\s\S]*技术关键点和欲保护点数据/);
});

test("历史附表标记不显示、不允许直接采用，同章后续有效建议仍可展示和采用", async () => {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { ChapterSuggestion } = require("../../src/modules/disclosure/components/guided/chapter-suggestion.tsx");
  const { tableMarker } = require("../../src/modules/disclosure/domain/disclosure-tables.ts");
  let stored = stateWithChapters();
  const section = "beneficialEffects";
  const marker = tableMarker(crypto.randomUUID());
  const content = "提取的原文。" + marker + "以下为原材料所附表格。";
  stored.suggestions = [{ section, content, sourceQuotes: [{ sourceId: "doc", quote: content }], reason: "复制原文" }];
  const task = () => ({ id: "test", state: structuredClone(stored), lastOperationId: null });
  const render = () => renderToStaticMarkup(createElement(ChapterSuggestion, {
    task: task(), section, currentText: stored.sections[section], feedback: null,
    disabled: false, dirty: false, onAccept() {},
  }));
  const { executeDisclosure } = loadMocked("../../src/modules/disclosure/server/runtime.ts", {
    "../../../bootstrap/mastra": { mastra: {} }, "./patent-search": {},
    "./task-service": {
      getDisclosureTask: async () => task(), claimDisclosure: async () => task(), failDisclosure: async () => {},
      commitDisclosure: async (_resource, _id, _cmd, state) => { stored = state; return { state }; },
    },
  });
  const accept = () => executeDisclosure("user", "test", command("accept", { section }));
  assert.equal(render(), "");
  const before = structuredClone(stored);
  await assert.rejects(accept(), error => error.status === 409);
  assert.deepEqual(stored, before);
  const valid = "改善冷却效果，见附表一。";
  stored.suggestions.push({ section, content: valid, reason: "优化" });
  const html = render();
  assert.ok(html.includes(valid));
  assert.ok(!html.includes(marker));
  await accept();
  assert.equal(stored.sections[section], valid);
});

test("采纳章节建议记录最近一次采纳前的原文，保存后保留", async () => {
  let stored = stateWithChapters();
  const task = () => ({ id: "test", state: structuredClone(stored), lastOperationId: null });
  const { executeDisclosure } = loadMocked("../../src/modules/disclosure/server/runtime.ts", {
    "../../../bootstrap/mastra": { mastra: {} }, "./patent-search": {},
    "./task-service": { getDisclosureTask: async () => task(), claimDisclosure: async () => task(), failDisclosure: async () => {}, commitDisclosure: async (_resource, _id, _cmd, state) => { stored = state; return { state }; } },
  });
  for (const section of ["techBackground", "beneficialEffects", "protectionPoints"]) {
    const before = stored.sections[section];
    stored.suggestions = [{ section, content: before + "修改内容", reason: "优化" }];
    await executeDisclosure("user", "test", command("accept", { section }));
    assert.equal(stored.chapterRevisionBases[section], before);
    assert.equal(stored.sections[section], before + "修改内容");
  }
  const saved = require("../../src/modules/disclosure/contracts.ts").stateSchema.parse(JSON.parse(JSON.stringify(stored)));
  assert.equal(saved.chapterRevisionBases.techBackground, "用户确认的背景");
  saved.suggestions = [{ section: "techBackground", content: "再次优化", reason: "优化" }]; stored = saved;
  await executeDisclosure("user", "test", command("accept", { section: "techBackground" }));
  assert.equal(stored.chapterRevisionBases.techBackground, "用户确认的背景修改内容");
});

test("撤销优化按章节恢复采用前的版本，保留其他编辑，拒绝覆盖本章节的新修改", async () => {
  const { canUndoOptimization } = require("../../src/modules/disclosure/domain/optimization-undo.ts");
  let stored = stateWithChapters();
  const background = stored.sections.techBackground;
  const [first, last] = original.split(/(?<=。)(?=温差)/);
  const originalBlocks = [{ id: "first", content: first }, { id: "last", content: last }];
  const initialText = originalBlocks.map(block => block.content).join("\n");
  const imageId = crypto.randomUUID();
  stored.sections.technicalSolution = initialText;
  stored.solutionBlocks = originalBlocks;
  stored.images = [{ id: imageId, name: "原图.png", caption: "水泵控制", detection: "passed", reason: "", textOffset: first.length + 1 }];
  stored.suggestions = [
    { section: "techBackground", content: "优化后的技术背景。", reason: "优化" },
    { section: "technicalSolution", content: polished, reason: "优化" },
  ];
  let version = 0, lastOperationId = null;
  const snapshots = new Map([[version, structuredClone(stored)]]);
  const task = () => ({ id: "test", version, state: structuredClone(stored), lastOperationId });
  const { executeDisclosure } = loadMocked("../../src/modules/disclosure/server/runtime.ts", {
    "../../../bootstrap/mastra": { mastra: {} }, "./patent-search": {},
    "./task-service": {
      getDisclosureTask: async () => task(),
      claimDisclosure: async (_resource, _id, cmd) => cmd.baseVersion === version ? task() : null,
      getDisclosureVersion: async (_resource, _id, snapshotVersion) => snapshots.get(snapshotVersion),
      failDisclosure: async () => {},
      commitDisclosure: async (_resource, _id, cmd, state) => {
        lastOperationId = cmd.operationId;
        stored = JSON.parse(JSON.stringify(state));
        snapshots.set(++version, stored);
        return task();
      },
    },
  });
  const execute = (action, fields) => executeDisclosure("owner", "test", command(action, { baseVersion: version, ...fields }));
  await execute("accept", { section: "techBackground" });
  await execute("accept", { section: "technicalSolution" });
  assert.equal(canUndoOptimization(stored, "techBackground"), true);
  assert.equal(canUndoOptimization(stored, "technicalSolution"), true);
  await execute("save-step", {
    sections: { beneficialEffects: "保留有益效果的手工修改。" },
    captions: [{ id: imageId, caption: "水泵控制流程" }],
  });
  await execute("undo-optimization", { section: "technicalSolution" });
  assert.equal(stored.sections.technicalSolution, initialText);
  assert.deepEqual(stored.solutionBlocks, originalBlocks);
  assert.equal(stored.images[0].textOffset, first.length + 1);
  assert.equal(stored.images[0].caption, "水泵控制流程");
  assert.equal(stored.solutionRevisionBase, undefined);
  assert.equal(canUndoOptimization(stored, "technicalSolution"), false);
  assert.equal(stored.sections.techBackground, "优化后的技术背景。");
  await execute("undo-optimization", { section: "techBackground" });
  assert.equal(stored.sections.techBackground, background);
  assert.equal(stored.sections.beneficialEffects, "保留有益效果的手工修改。");
  assert.equal(stored.chapterRevisionBases?.techBackground, undefined);
  stored.suggestions = [{ section: "techBackground", content: "第二次优化。", reason: "优化" }];
  await execute("accept", { section: "techBackground" });
  await execute("save-step", { sections: { techBackground: "采用后又手工更新的背景。" } });
  assert.equal(canUndoOptimization(stored, "techBackground"), false);
  await assert.rejects(execute("undo-optimization", { section: "techBackground" }), /章节已修改/);
  assert.equal(stored.sections.techBackground, "采用后又手工更新的背景。");
});

test("任务锁续期绑定当前用户和当前操作，不改动文稿版本", async () => {
  let statement, parameters;
  const { renewDisclosureLease } = loadMocked(
    "../../src/modules/disclosure/server/task-service.ts",
    {
      "../../../infrastructure/database/mastra-store": {
        mastraStore: {
          db: {
            async none(sql, args) {
              statement = sql;
              parameters = args;
            },
          },
        },
      },
    },
  );
  await renewDisclosureLease("user-a", "task-a", "operation-a");
  assert.deepEqual(parameters, ["task-a", "user-a", "operation-a"]);
  assert.match(statement, /resource_id=\$2/);
  assert.match(statement, /operation_id=\$3/);
  assert.match(statement, /status='running'/);
  assert.doesNotMatch(statement, /SET[\s\S]*version\s*=/);
});
