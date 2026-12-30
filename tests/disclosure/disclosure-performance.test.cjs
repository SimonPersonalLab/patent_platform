require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const vm = require("node:vm");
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
const contracts = require("../../src/modules/disclosure/contracts.ts");
const {
  mapWithConcurrency,
} = require("../../src/modules/disclosure/server/concurrency.ts");
const { z } = require("zod");
const writingFlow = require("../../src/modules/disclosure/domain/writing-flow.ts");
test("进入最后一步自动核查，保存期间等待，同一内容不重复核查", async () => {
  const source = ts.createSourceFile("workspace.tsx", fs.readFileSync("src/modules/disclosure/components/disclosure-guided-workspace.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect, checkLogic;
  const find = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "checkLogic")
      checkLogic = node.initializer.getText(source);
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect" && node.arguments[0]?.getText(source).includes("const key = logicCheckKey")) effect = node.arguments[0].getText(source);
    ts.forEachChild(node, find);
  };
  find(source);
  assert.ok(effect);
  assert.ok(checkLogic);
  const pending = deferred();
  const calls = [];
  const context = vm.createContext({ step: 4, task: {id:"task"}, working:false, saving:true, dirty:false,
    inFlight:{current:false},logicCheck:null,logicCheckKey:"task:content",materialPending:false,
    setLogicCheck(value) { context.logicCheck = typeof value === "function" ? value(context.logicCheck) : value; },
    useEventCallback: callback => callback,
    run: action => action(context.task),
    post: (task, input) => { calls.push([task.id, input.action]); return pending.promise; },
  });
  vm.runInContext(ts.transpileModule(`const checkLogic = ${checkLogic}; globalThis.effect = ${effect}`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  context.effect();
  assert.equal(calls.length,0);
  context.saving=false;
  context.materialPending=true;
  context.effect();
  assert.equal(calls.length,0);
  context.materialPending=false;
  context.effect();
  assert.deepEqual(calls, [["task", "check"]]);
  assert.equal(context.logicCheck.status,"running");
  context.effect();
  assert.equal(calls.length,1);
  pending.resolve({state:{messages:[{text:"章节逻辑核查完成，未发现明确的章节冲突。"}]}});
  await pending.promise;
  assert.equal(context.logicCheck.status,"done");
  context.effect();
  assert.equal(calls.length,1);
  context.step=3;
  context.effect();
  assert.equal(context.logicCheck,null);
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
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
const original =
  "温度传感器进行采集电池温度，控制器进行比较温差并调节水泵转速。";
const stateWithSolution = () => {
  const state = contracts.initialState();
  state.sections.technicalSolution = original;
  state.sources.push({
    id: "user",
    label: "用户编辑：technicalSolution",
    text: original,
  });
  return state;
};
const command = (action) =>
  contracts.commandSchema.parse({
    action,
    operationId: crypto.randomUUID(),
    baseVersion: 0,
  });
const result = () =>
  contracts.modelResultSchema.parse({
    reply: "",
    facts: [],
    questions: [],
    patches: [],
    issues: [],
  });
const issue = (message) => ({
  section: "technicalSolution",
  severity: "warning",
  message,
});

test(
  "有界并发无需等待上一项完成即可启动下一项，保持顺序且不超出上限",
  { timeout: 5000 },
  async () => {
    const gates = Array.from({ length: 5 }, deferred);
    const started = Array.from({ length: 5 }, deferred);
    let active = 0;
    let maximum = 0;
    const run = mapWithConcurrency([0, 1, 2, 3, 4], 2, async (item) => {
      active++;
      maximum = Math.max(maximum, active);
      started[item].resolve();
      await gates[item].promise;
      active--;
      return item * 10;
    });
    await Promise.all([started[0].promise, started[1].promise]);
    assert.equal(active, 2);
    gates[1].resolve();
    await started[2].promise;
    gates[2].resolve();
    await started[3].promise;
    gates[0].resolve();
    await started[4].promise;
    gates[4].resolve();
    gates[3].resolve();
    assert.deepEqual(await run, [0, 10, 20, 30, 40]);
    assert.equal(maximum, 2);
    assert.deepEqual(
      await mapWithConcurrency([], 2, async () => {
        throw new Error("空数组不能执行");
      }),
      [],
    );
    await assert.rejects(
      mapWithConcurrency([1], 0, async (n) => n),
      RangeError,
    );
    await assert.rejects(
      mapWithConcurrency([1], 2, async () => {
        throw new Error("失败");
      }),
      /失败/,
    );
  },
);

test(
  "文字优化与三项检测同时启动，检测先完成时保留全部结果",
  { timeout: 5000 },
  async () => {
    const steps = {};
    const polishGate = deferred();
    const polishStarted = deferred();
    const checksStarted = deferred();
    const names = [
      "detectDisclosureProblemsTool",
      "checkDisclosureImagesTool",
      "explainDisclosureTermsTool",
    ];
    const gates = names.map(deferred);
    const started = [];
    const imageId = crypto.randomUUID();
    const tool = (execute) => ({ execute });
    const tools = {
      polishDisclosureSolutionTool: tool(async ({ result: input }) => {
        polishStarted.resolve();
        await polishGate.promise;
        const next = structuredClone(input);
        next.patches.push({
          section: "technicalSolution",
          content: original.replace(/进行/g, ""),
          reason: "仅语言优化",
        });
        next.issues.push(issue("优化提示"));
        next.reply = "已提供优化建议";
        return next;
      }),
      ...Object.fromEntries(
        names.map((name, index) => [
          name,
          tool(async ({ result: input }) => {
            assert.equal(input.patches.length, 0, "检测基于原稿，不依赖优化建议");
            started.push(name);
            if (started.length === 3) checksStarted.resolve();
            await gates[index].promise;
            const next = structuredClone(input);
            next.issues.push(issue(name));
            if (index === 0) {
              next.reply = "问题已检测";
              next.figureRequirements = [{ type: "flowchart", quote: original }];
              next.solutionCompleteness = { level: "complete", reason: "已说明温差与调速的关系。", missingItems: [] };
            }
            if (index === 1)
              next.imageChecks = [
                { id: imageId, detection: "passed", reason: "合格" },
              ];
            if (index === 2)
              next.keywords = [{ term: "温度传感器", definition: "测温器件" }];
            return next;
          }),
        ]),
      ),
    };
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
        createStep: (step) => {
          steps[step.id] = step;
          return step;
        },
        createWorkflow: () => chain,
      },
      "@mastra/core/tools": { noopObserve: {} },
      "../agents/disclosure-agent": { planDisclosureTools: () => ({}) },
      "../tools/disclosure-tools": {
        disclosureFeatureTools: tools,
        disclosureToolInputSchema: z.object({
          state: contracts.stateSchema,
          command: contracts.commandSchema,
          result: contracts.modelResultSchema,
          imageAssets: z.array(z.any()).optional(),
        }),
        validateUserSolutionTool: tool(async (input) => ({
          ready: true,
          result: input.result,
        })),
        applyDisclosureResultTool: tool(async ({ state }) => state),
      },
    });
    const state = stateWithSolution();
    const run = steps["execute-disclosure-tools"].execute({
      inputData: {
        state,
        command: command("optimize-solution"),
        plan: {
          requiresSolution: false,
          tools: ["polishDisclosureSolutionTool", ...names],
        },
      },
    });
    await polishStarted.promise;
    await checksStarted.promise;
    assert.deepEqual(started, names);
    for (const gate of [...gates].reverse()) gate.resolve();
    polishGate.resolve();
    const output = (await run).result;
    assert.deepEqual(
      output.issues.map(({ message }) => message),
      ["优化提示", ...names],
    );
    assert.equal(output.imageChecks[0].id, imageId);
    assert.equal(output.keywords[0].term, "温度传感器");
    assert.equal(output.patches.length, 1);
    assert.equal(output.reply, "已提供优化建议");
    assert.deepEqual(output.figureRequirements, [{ type: "flowchart", quote: original }]);
    assert.equal(output.solutionCompleteness.level, "complete");
    assert.equal(state.sections.technicalSolution, original);
    const retry = () => steps["execute-disclosure-tools"].execute({
      inputData: { state, command: command("optimize-solution"),
        plan: { requiresSolution: false, tools: ["polishDisclosureSolutionTool", "detectDisclosureProblemsTool"] } },
    });
    const detection = tools.detectDisclosureProblemsTool;
    const fail = tool(async () => { throw Object.assign(new Error("sensitive"), { status: 500 }); });
    tools.detectDisclosureProblemsTool = fail;
    const polished = (await retry()).result;
    assert.equal(polished.patches.length, 1);
    assert.match(polished.issues.at(-1).message, /问题检测工具暂未完成.*500/);
    tools.detectDisclosureProblemsTool = detection;
    tools.polishDisclosureSolutionTool = fail;
    const detected = (await retry()).result;
    assert.equal(detected.solutionCompleteness.level, "complete");
    assert.equal(detected.patches.length, 0);
    assert.match(detected.issues[0].message, /语言优化未完成.*500/);
  },
);

function adapterWith(overrides) {
  const unused = async () => {
    throw new Error("不应调用此服务");
  };
  return loadMocked("../../src/modules/disclosure/server/service-adapter.ts", {
    "@/modules/disclosure/server/services/material-organization/service": {
      organizeDisclosureMaterials: unused,
    },
    "@/modules/disclosure/server/services/background-generation/service": {
      generateBackground: unused,
    },
    "@/modules/disclosure/server/services/beneficial-effect-generation/service": {
      generateBeneficialEffects: unused,
    },
    "@/modules/disclosure/server/services/pre-protection-point-generation/service": {
      generateProtectionPoints: unused,
    },
    "@/modules/disclosure/server/services/proposal-text-optimization/service": {
      optimizeProposalText: unused,
    },
    "@/modules/disclosure/server/services/problem-detection/service": {
      analyzeDisclosureProblems: unused,
    },
    "@/modules/disclosure/server/services/explanation-of-keywords/service": {
      generateKeywordsExplanation: unused,
    },
    "@/modules/disclosure/server/services/image-detection/service": {
      detectImageProperties: unused,
    },
    ...overrides,
  });
}

test("无效正文不调用模型，专业短句的部分完整结论可直接用于有益效果生成", async () => {
  const calls = [];
  const { runDisclosureFeature } = adapterWith({
    "@/modules/disclosure/server/services/proposal-text-optimization/service": {
      optimizeProposalText: async ({ text }) => { calls.push("polish"); return text.replace("然后", "随后"); },
    },
    "@/modules/disclosure/server/services/problem-detection/service": {
      analyzeDisclosureProblems: async ({ technicalSolution }, review) => {
        calls.push(technicalSolution);
        assert.ok(review.assessCompleteness);
        return { text: "", completeness: { level: "partial", reason: "从动件的止转关系尚不明确。", missingItems: ["棘爪与何部件啮合？"] } };
      },
    },
    "@/modules/disclosure/server/services/beneficial-effect-generation/service": {
      generateBeneficialEffects: async () => { calls.push("benefits"); return { content: "测试" }; },
    },
  });
  const state = stateWithSolution();
  const run = (feature, action = "optimize-solution") => runDisclosureFeature(feature, { state, command: command(action), result: result() });
  for (const value of ["", "……", "!!!", "待补充", "aaaaaaa"]) {
    state.sections.technicalSolution = state.sources[0].text = value;
    await Promise.all([run("problems"), run("polish"), run("terms")]);
  }
  assert.deepEqual(calls, []);
  const text = "棘爪啮合。然后，卷筒止转。";
  state.sections.technicalSolution = state.sources[0].text = text;
  const polish = await run("polish");
  const problems = await run("problems");
  assert.equal(problems.solutionCompleteness.level, "partial");
  assert.equal(polish.patches[0].content, text.replace("然后", "随后"));
  state.problemDetection = { sections: { ...state.sections }, issues: [], completeness: problems.solutionCompleteness };
  const generated = await run("benefits", "generate-benefits");
  assert.equal(generated.patches[0].section, "beneficialEffects");
  assert.deepEqual(calls, ["polish", text, "benefits"]);
});

test(
  "方案分栏最多两项并发，某栏失败只保留该栏原文，分栏顺序不变",
  { timeout: 5000 },
  async () => {
    const gates = Array.from({ length: 3 }, deferred);
    const starts = Array.from({ length: 3 }, deferred);
    let calls = 0;
    const { runDisclosureFeature } = adapterWith({
      "@/modules/disclosure/server/services/proposal-text-optimization/service": {
        optimizeProposalText: async ({ text }) => {
          const index = calls++;
          starts[index].resolve();
          await gates[index].promise;
          if (index === 1) throw new Error("单栏服务不可用");
          return text.replace(/进行/g, "");
        },
      },
    });
    const state = stateWithSolution();
    const longDraft = Array(8).fill(original).join("\n");
    state.solutionBlocks = [0, 1, 2].map((id) => ({
      id: String(id),
      content: longDraft,
    }));
    state.sections.technicalSolution = state.solutionBlocks
      .map(({ content }) => content)
      .join("\n");
    state.sources[0].text = state.sections.technicalSolution;
    const run = runDisclosureFeature("polish", {
      state,
      command: command("optimize-solution"),
      result: result(),
    });
    await Promise.all([starts[0].promise, starts[1].promise]);
    assert.equal(calls, 2);
    gates[1].resolve();
    await starts[2].promise;
    gates[2].resolve();
    gates[0].resolve();
    const output = await run;
    assert.deepEqual(
      output.patches[0].solutionBlocks.map(({ id }) => id),
      ["0", "1", "2"],
    );
    assert.equal(output.patches[0].solutionBlocks[1].content, longDraft);
    assert.equal(
      output.patches[0].solutionBlocks[0].content,
      longDraft.replace(/进行/g, ""),
    );
    assert.match(output.issues[0].message, /描述 2/);
    assert.equal(state.solutionBlocks[0].content, longDraft);
  },
);

test(
  "每张图片一次合并检测、最多两张并发，格式失败不掩盖有效图文核验",
  { timeout: 5000 },
  async () => {
    const gates = Array.from({ length: 3 }, deferred);
    const starts = Array.from({ length: 3 }, deferred);
    let formats = 0;
    const { runDisclosureFeature } = adapterWith({
      "@/modules/disclosure/server/services/image-detection/service": {
        detectImageProperties: async () => {
          const index = formats++;
          starts[index].resolve();
          await gates[index].promise;
          return {
            isWhiteBackground: true,
            isBlackLines: true,
            isLineDrawing: index !== 0,
            reason: "合格",
            review: {
              status: "warning",
              summary: `图注${index}`,
              detectedLabels: [],
              issues: ["请补充图注"],
            },
          };
        },
      },
    });
    const state = stateWithSolution();
    state.images = [0, 1, 2].map((id) => ({
      id: crypto.randomUUID(),
      name: `${id}.png`,
      caption: "",
      detection: "pending",
      reason: "待检查",
    }));
    const png = Buffer.alloc(32);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(100, 16);
    png.writeUInt32BE(100, 20);
    const run = runDisclosureFeature("images", {
      state,
      command: command("check-images"),
      result: result(),
      imageAssets: state.images.map(({ id }) => ({
        id,
        mime: "image/png",
        base64: png.toString("base64"),
      })),
    });
    await Promise.all(starts.slice(0, 2).map(({ promise }) => promise));
    assert.equal(formats, 2);
    gates[1].resolve();
    await starts[2].promise;
    assert.equal(formats, 3);
    gates[2].resolve();
    gates[0].resolve();
    const output = await run;
    assert.deepEqual(
      output.imageChecks.map(({ id }) => id),
      state.images.map(({ id }) => id),
    );
    assert.equal(output.imageChecks[0].detection, "warning");
    assert.equal(output.imageChecks[0].review.status, "warning");
    assert.equal(output.imageChecks[1].detection, "passed");
    assert.equal(output.imageChecks[1].review.summary, "图注1");
  },
);

// 执行界面实际的保存与操作函数，验证请求数量和版本衔接，不访问用户数据库。
test("总体优化图片工具保留流程图分类，彩色不再被重复的黑白判断否决",async()=>{
 const {runDisclosureFeature}=adapterWith({"@/modules/disclosure/server/services/image-detection/service":{
  detectImageProperties:async()=>({imageType:"flowchart",isWhiteBackground:false,isBlackLines:false,isLineDrawing:true,reason:"清晰彩色流程图",review:{status:"passed",summary:"图文一致",detectedLabels:[],issues:[]}}),
 }});
 const state=stateWithSolution(),id=crypto.randomUUID();
 state.images=[{id,name:"flow.png",caption:"控制流程",detection:"pending",reason:""}];
 const png=Buffer.alloc(32);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(100,16);png.writeUInt32BE(100,20);
 const output=await runDisclosureFeature("images",{state,command:command("check-images"),result:result(),imageAssets:[{id,mime:"image/png",base64:png.toString("base64")}]});
 assert.equal(output.imageChecks[0].detection,"passed");assert.equal(output.imageChecks[0].review.status,"passed");
 assert.equal(output.imageChecks[0].imageType,"flowchart");
});
test("附图分项回写，批量复用完整结果，失败及手动重试仍调用模型", async () => {
  const { withFigureProgress } = require("../../src/modules/disclosure/server/services/image-detection/progress.ts");
  let calls = 0;
  const { runDisclosureFeature } = adapterWith({
    "@/modules/disclosure/server/services/image-detection/service": {
      detectImageProperties: async () => {
        if (++calls === 2) throw Error("fixture");
        return { imageType:"flowchart",isWhiteBackground:true,isBlackLines:true,isLineDrawing:true,reason:"清晰",
          review:{status:"passed",summary:"一致",detectedLabels:[],issues:[]} };
      },
    },
  });
  const state = stateWithSolution();
  state.images = [1,2].map(i=>({id:crypto.randomUUID(), name:i+".png", caption:"图"+i, detection:"pending", reason:""}));
  const png = await require("sharp")({create:{width:120,height:120,channels:3,background:"white"}}).png().toBuffer();
  const imageAssets = state.images.map(({id})=>({id,mime:"image/png",base64:png.toString("base64")}));
  const phases=[];
  const check = imageId => withFigureProgress(async (image, phase)=>{
    phases.push(phase);
    if (phase!=="running") Object.assign(state.images.find(item=>item.id===image.id), image);
  },()=>runDisclosureFeature("images",{state,command:{...command("check-images"),imageId},result:result(),imageAssets}));
  await check();
  assert.deepEqual(phases.sort(),["done","failed","running","running"]);
  await check();
  assert.equal(calls,3);
  await check();
  assert.equal(calls,3);
  await check(state.images[0].id);
  assert.equal(calls,4);
});

function frontendFunctions() {
  const file = ts.createSourceFile(
    "workspace.tsx",
    fs.readFileSync(
      "src/modules/disclosure/components/disclosure-guided-workspace.tsx",
      "utf8",
    ),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const state = stateWithSolution();
  state.writingStep = 3;
  state.sections.beneficialEffects = "改善温控响应。";
  const task = { id: crypto.randomUUID(), version: 7, state };
  const posts = [];
  const historyGate = deferred();
  const historyStarted = deferred();
  const sandbox = {
    operation: { begin: () => ({}), finish() {} },
    isOperationAbort: () => false,
    initialState: contracts.initialState,
    writingDraftKey: writingFlow.writingDraftKey,
    getDisclosureWritingStep: writingFlow.getDisclosureWritingStep,
    latest: {
      current: {
        task,
        draft: {
          sections: structuredClone(state.sections),
          solutionBlocks: [{ id: "solution", content: original }],
          keywords: [],
          captions: [],
          writingStep: 3,
        },
      },
    },
    savePromise: { current: null },
    inFlight: { current: false },
    working: false,
    operationBusy: false,
    busy: false,
    error: "",
    setBusy(value) {
      sandbox.busy = value;
    },
    setError(value) {
      sandbox.error = value;
    },
    applyTask(value) {
      sandbox.latest.current.task = value;
    },
    post: async (current, action) => {
      posts.push({ baseVersion: current.version, ...action });
      return {
        ...current,
        version: current.version + 1,
        state:
          action.action === "save-step"
            ? { ...current.state, ...action }
            : current.state,
      };
    },
    refreshList: () => {
      historyStarted.resolve();
      return historyGate.promise;
    },
  };
  const context = vm.createContext(sandbox);
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name.getText(file);
      if (
        ["blocksFor", "inferredStep", "savedKey", "save", "run"].includes(name)
      ) {
        vm.runInContext(
          ts.transpileModule(
            `globalThis.${name} = ${node.initializer.getText(file)}`,
            { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
          ).outputText,
          context,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { sandbox, posts, task, historyGate, historyStarted };
}

test("界面已保存草稿不重复发请求，修改内容或切换步骤仍保存一次", async () => {
  const { sandbox, posts, task } = frontendFunctions();
  assert.equal(await sandbox.save(task), task);
  assert.equal(posts.length, 0);
  sandbox.latest.current.draft.sections.beneficialEffects =
    "有助于改善温控响应。";
  const changed = await sandbox.save(task);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].baseVersion, 7);
  await sandbox.save(changed, 4);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].writingStep, 4);
  assert.equal(posts[1].baseVersion, 8);
});

test(
  "优化等待正在进行的自动保存并使用最新版本，历史刷新不阻塞优化完成",
  { timeout: 5000 },
  async () => {
    const { sandbox, posts, task, historyGate, historyStarted } =
      frontendFunctions();
    const autosave = deferred();
    sandbox.savePromise.current = autosave.promise;
    const run = sandbox.run(async (current) => {
      current = await sandbox.save(current);
      return sandbox.post(current, {
        action: "revise",
        section: "beneficialEffects",
      });
    });
    assert.equal(posts.length, 0);
    sandbox.latest.current.task = { ...task, version: 8 };
    autosave.resolve(true);
    await historyStarted.promise;
    const output = await run;
    assert.equal(posts.length, 1);
    assert.equal(posts[0].action, "revise");
    assert.equal(posts[0].baseVersion, 8);
    assert.equal(output.version, 9);
    assert.equal(sandbox.busy, false);
    historyGate.resolve();
  },
);

test("首次处理创建草稿后取消，重试沿用已创建任务而不重复创建",async()=>{
  const {sandbox,task}=frontendFunctions();
  let creates=0;
  sandbox.latest.current.task=null;
  sandbox.activeId={current:null};
  sandbox.setTask=()=>{};
  sandbox.create=async()=>{creates++;return task;};
  sandbox.isOperationAbort=error=>error.name==="AbortError";
  await sandbox.run(async()=>{throw Object.assign(new Error("cancelled"),{name:"AbortError"});});
  assert.equal(sandbox.latest.current.task.id,task.id);
  assert.equal(sandbox.activeId.current,task.id);
  assert.equal(sandbox.busy,false);
  await sandbox.run(async current=>current);
  assert.equal(creates,1);
});

test("问题检测按完整行处理长表，失败批次有说明且已完成批次的提示仍保留", async () => {
  const state=stateWithSolution();
  const {updatePastedTables}=require("../../src/modules/disclosure/domain/pasted-tables.ts");
  const rows=[["工况","结果"],...Array.from({length:140},(_,index)=>["工况"+index,"温度记录".repeat(30)])];
  updatePastedTables(state,{action:"paste-table",operationId:crypto.randomUUID(),section:"technicalSolution",tableRows:rows.map(row=>row.map(text=>({text,rowSpan:1,columnSpan:1})))});
  const packets=[];
  const {runDisclosureFeature}=adapterWith({
    "@/modules/disclosure/server/services/problem-detection/service":{
      analyzeDisclosureProblems: async ({technicalSolution})=>{
        packets.push(technicalSolution);
        if(technicalSolution.includes("工况139")) throw new Error("fixture");
        return {text:"第一批发现了需要检查的工况参数。",figureRequirements:[]};
      }
    }
  });
  const output=await runDisclosureFeature("problems",{state,command:command("check-solution"),result:result()});
  assert.ok(packets.length>1);
  assert.ok(packets.every(packet=>packet.includes("C1=工况")&&packet.includes(original)));
  assert.equal(packets.join("\n").match(/^R\d+\t/gm).length,140);
  assert.ok(output.issues.some(issue=>issue.message.includes("第一批发现")));
  assert.ok(output.issues.some(issue=>issue.message.includes("批未完成核查")));
});
