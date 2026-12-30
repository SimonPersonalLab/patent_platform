require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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
const {
  initialState,
  stateSchema,
} = require("../../src/modules/disclosure/contracts.ts");
const {
  writingSteps,
  getDisclosureWritingStep,
  getDisclosureReviewedStep,
  missingWritingFields,
  saveDisclosureWritingStep,
  shouldCheckOnFirstSolutionEntry,
} = require("../../src/modules/disclosure/domain/writing-flow.ts");
test("首次从背景进入方案只检查已有图片，纯文字不检测，返回时不重复", () => {
 const state=initialState();
 state.writingStep=1; state.reviewedStep=1;
 assert.equal(shouldCheckOnFirstSolutionEntry(state,2),false);
 state.sections.technicalSolution="传感器采集温度并控制冷却泵的转速。";
 assert.equal(shouldCheckOnFirstSolutionEntry(state,2),false);
 state.images.push({id:crypto.randomUUID()});
 assert.equal(shouldCheckOnFirstSolutionEntry(state,2),true);
 state.reviewedStep=2;
 assert.equal(shouldCheckOnFirstSolutionEntry(state,2),false);
});
const {
  inspectTechnicalSolution,
  getUserTechnicalSolution,
} = require("../../src/modules/disclosure/domain/technical-solution-policy.ts");
const command = (extra) => ({
  action: "save-step",
  operationId: crypto.randomUUID(),
  baseVersion: 0,
  message: "",
  ...extra,
});
const basics = {
  inventionName: "电池冷却",
  contactPerson: "张三",
  technicalField: "电池热管理",
  applicationType: "发明",
};
const core =
  "温度传感器采集电池温度，控制器比较温差并输出控制信号，调节水泵转速。";

test("全部栏目提取完成也停在第一步，保存不推进审查，不能直接跳到文档", () => {
  let state = initialState();
  state.sections = {
    ...state.sections,
    ...basics,
    technicalSolution: core,
    techBackground: "背景",
    beneficialEffects: "效果",
    protectionPoints: "保护点",
  };
  assert.deepEqual(missingWritingFields(state, 4), []);
  assert.equal(getDisclosureWritingStep(state), 0);
  assert.equal(getDisclosureReviewedStep(state), 0);
  state = saveDisclosureWritingStep(
    state,
    command({ writingStep: 0, sections: state.sections }),
  );
  assert.equal(getDisclosureReviewedStep(state), 0);
  for (const writingStep of [2, 3, 4])
    assert.throws(
      () => saveDisclosureWritingStep(state, command({ writingStep })),
      /不能跳过未审查步骤/,
    );
  for (let writingStep = 1; writingStep <= 4; writingStep++) {
    state = saveDisclosureWritingStep(state, command({ writingStep }));
    assert.equal(getDisclosureWritingStep(state), writingStep);
    assert.equal(getDisclosureReviewedStep(state), writingStep);
  }
  state = saveDisclosureWritingStep(state, command({ writingStep: 1 }));
  assert.equal(getDisclosureReviewedStep(state), 4, "返回修改不丢失已审查进度");
  assert.equal(
    getDisclosureReviewedStep(
      stateSchema.parse(JSON.parse(JSON.stringify(state))),
    ),
    4,
  );
});

test("先填写背景，再填写方案，必填门槛与步骤一致", () => {
 assert.deepEqual(writingSteps, ["基本信息","技术背景","技术方案","有益效果","生成文档"]);
 let state=saveDisclosureWritingStep(initialState(),command({sections:basics,writingStep:1}));
 assert.equal(writingSteps[getDisclosureWritingStep(state)],"技术背景");
 assert.deepEqual(missingWritingFields(state,2),["techBackground"]);
 assert.throws(()=>saveDisclosureWritingStep(state,command({writingStep:2})),/必填/);
 state=saveDisclosureWritingStep(state,command({sections:{techBackground:"现有温控响应慢。"},writingStep:2}));
 assert.equal(writingSteps[getDisclosureWritingStep(state)],"技术方案");
 assert.deepEqual(missingWritingFields(state,3),["technicalSolution"]);
 state=saveDisclosureWritingStep(state,command({solutionBlocks:[{id:"solution",content:core}],writingStep:3}));
 assert.equal(writingSteps[getDisclosureWritingStep(state)],"有益效果");
 assert.equal(inspectTechnicalSolution(getUserTechnicalSolution(state)).ready,true);
});
test("旧历史草稿映射到相同章节，保存后标记新版，不重复交换步骤", () => {
  for (let previousStep = 0; previousStep <= 4; previousStep++) {
    const legacy = initialState();
    legacy.writingFlowVersion=2;
    legacy.writingStep = previousStep;
    legacy.sections = {
      ...legacy.sections,
      ...basics,
      technicalSolution: core,
      techBackground: "用户原背景",
    };
    const before = structuredClone(legacy);
    const expected = [0, 2, 1, 3, 4][previousStep];
    const parsed = stateSchema.parse(legacy);
    assert.equal(getDisclosureWritingStep(parsed), expected);
    const saved = saveDisclosureWritingStep(
      parsed,
      command({ writingStep: expected }),
    );
    assert.equal(saved.writingStep, expected);
    assert.equal(saved.writingFlowVersion, 3);
    assert.equal(getDisclosureWritingStep(stateSchema.parse(saved)), expected);
    assert.deepEqual(saved.sections, legacy.sections);
    assert.deepEqual(legacy, before);
    const withoutStep = saveDisclosureWritingStep(parsed, command({}));
    assert.equal(getDisclosureWritingStep(withoutStep), expected);
  }
});

test("旧背景步骤缺少核心方案时能保存当前原稿并返回方案步骤，不能直接进入效果", () => {
  const state = initialState();
  delete state.writingFlowVersion;
  state.writingStep = 1;
  state.sections = { ...state.sections, ...basics, techBackground: "历史背景" };
  const saved = saveDisclosureWritingStep(
    state,
    command({ writingStep: 2, sections: { techBackground: "修改后的背景" } }),
  );
  assert.equal(saved.sections.techBackground, "修改后的背景");
  assert.throws(
    () => saveDisclosureWritingStep(saved, command({ writingStep: 3 })),
    /必填/,
  );
  const back = saveDisclosureWritingStep(saved, command({ writingStep: 2 }));
  assert.equal(writingSteps[getDisclosureWritingStep(back)], "技术方案");
});

test("无步骤编号的历史记录按新顺序推断进度", () => {
  const state = initialState();
  delete state.writingFlowVersion;
  delete state.writingStep;
  assert.equal(getDisclosureWritingStep(state), 0);
  state.sections.technicalSolution = core;
  assert.equal(getDisclosureWritingStep(state), 2);
  state.sections.techBackground = "背景";
  assert.equal(getDisclosureWritingStep(state), 2);
  state.sections.beneficialEffects = "效果";
  state.sections.protectionPoints = "保护点";
  assert.equal(getDisclosureWritingStep(state), 3);
});

test("界面的章节跳转索引与新流程一致", () => {
  const source = ts.createSourceFile(
    "workspace.tsx",
    fs.readFileSync(
      "src/modules/disclosure/components/disclosure-guided-workspace.tsx",
      "utf8",
    ),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const context = vm.createContext({});
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(source) === "sectionStep"
    ) {
      vm.runInContext(
        ts.transpileModule(
          `globalThis.sectionStep = ${node.initializer.getText(source)}`,
          { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
        ).outputText,
        context,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const [section, index] of Object.entries({
    inventionName: 0,
    technicalSolution: 2,
    techBackground: 1,
    beneficialEffects: 3,
    protectionPoints: 3,
  }))
    assert.equal(context.sectionStep(section), index);
});

test("下载接口拒绝栏目齐全但尚未审查的版本，完成逐步审查后才导出", async () => {
  const state = initialState();
  state.sections = {
    ...state.sections,
    ...basics,
    technicalSolution: core,
    techBackground: "背景",
    beneficialEffects: "效果",
    protectionPoints: "保护点",
  };
  let exports = 0;
  const module = { exports: {} };
  const mocks = {
    "@/modules/conversations/server/anonymous-session": {
      getAnonymousResourceId: async () => "user",
    },
    "@/modules/disclosure/server/task-service": {
      getDisclosureVersion: async () => state,
      getDisclosureAsset: async () => {
        throw new Error("无图片时不能读取素材");
      },
    },
    "@/modules/disclosure/server/export": {
      exportDisclosure: async () => {
        exports++;
        return Buffer.from("synthetic word");
      },
    },
    "@/modules/disclosure/domain/writing-flow": { getDisclosureReviewedStep },
    "@/modules/disclosure/server/http": {
      uuid: require("zod").z.string().uuid(),
      disclosureError: (error) =>
        Response.json({ error: error.message }, { status: 500 }),
    },
  };
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync("app/api/agent/disclosures/[id]/export/route.ts", "utf8"),
      {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText,
    {
      module,
      exports: module.exports,
      Response,
      URL,
      Uint8Array,
      require: (name) =>
        Object.hasOwn(mocks, name) ? mocks[name] : require(name),
    },
  );
  const context = {
    params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
  };
  const request = () => new Request("http://localhost/export?version=1");
  const rejected = await module.exports.GET(request(), context);
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /逐步审查/);
  assert.equal(exports, 0);
  state.reviewedStep = 4;
  state.writingStep = 4;
  assert.equal((await module.exports.GET(request(), context)).status, 200);
  assert.equal(exports, 1);
});
