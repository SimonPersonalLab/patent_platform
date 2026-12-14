require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { solutionRevisions } = require("../../src/modules/disclosure/domain/solution-revisions.ts");
const { saveDisclosureWritingStep } = require("../../src/modules/disclosure/domain/writing-flow.ts");
const { initialState, stateSchema } = require("../../src/modules/disclosure/contracts.ts");
const { hasMeaningfulChapterOptimization, hasMeaningfulOptimization } = require("../../src/modules/disclosure/domain/optimization-value.ts");

test("零星措辞和标点变化不生成建议，实质性重组仍生成建议", () => {
  const original = "变频泵根据出口烟尘浓度调节频率，从而减少系统运行能耗。循环泵按需启动，防止烟尘浓度超标。";
  assert.equal(hasMeaningfulOptimization(original, original.replace("减少", "有助于减少").replace("防止", "有助于防止").replace("，从而", "。从而")), false);
  assert.equal(hasMeaningfulOptimization(original, "出口烟尘浓度用于修正变频泵的频率。通过按需启动循环泵，系统可降低能耗并控制烟尘排放。"), true);
});

test("删除编号和零星修饰词不产生优化建议，编号不影响句首指代判断", () => {
  const original = "1、该模具通过固定板与推板的连接结构导引顶针，大幅提升透镜产品的光学性能与合格率。\n2、该模具通过气流导流管将气体通入型腔，配合顶针的柔性顶出作用力，显著提高产品的良品率与使用性能。";
  const candidate = original.replace(/^\d、/gm, "").replace("大幅", "有助于").replace("柔性", "").replace("显著", "有助于");
  assert.equal(hasMeaningfulOptimization(original, candidate), false);
});

test("章节筛选保留已核实的简短口语修订，过滤单独添加的连接词", () => {
  const draft = "水泵罢工时，控制器停止供电。";
  assert.equal(hasMeaningfulChapterOptimization(draft, "水泵故障时，控制器停止供电。", true), true);
  assert.equal(hasMeaningfulChapterOptimization(draft, "因此，水泵罢工时，控制器停止供电。", true), false);
});

test("修订对照保留新增、删除及两侧原文", () => {
  const parts = solutionRevisions("传感器采集温度并发送信号", "传感器采集压力并发送数据");
  assert.equal(parts.filter(p => p.kind !== "added").map(p => p.text).join(""), "传感器采集温度并发送信号");
  assert.equal(parts.filter(p => p.kind !== "deleted").map(p => p.text).join(""), "传感器采集压力并发送数据");
  assert.ok(parts.some(p => p.kind === "deleted"));
  assert.ok(parts.some(p => p.kind === "added"));
});

test("自动保存后保留首次修改前方案并通过状态校验", () => {
  const state = initialState();
  state.sections.technicalSolution = "原始方案";
  const command = { operationId: "test", sections: { ...state.sections, technicalSolution: "修改方案" } };
  const next = saveDisclosureWritingStep(state, command);
  assert.equal(next.solutionRevisionBase, "原始方案");
  const again = saveDisclosureWritingStep(next, { ...command, sections: { ...command.sections, technicalSolution: "再次修改" } });
  assert.equal(stateSchema.parse(again).solutionRevisionBase, "原始方案");
});
