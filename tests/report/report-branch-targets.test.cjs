require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareBranchTargets } = require("../../src/modules/report/server/branch-targets.ts");
const { classifyTargetsV2 } = require("../../src/modules/report/server/classification-v2.ts");
const { reportWorkflowContextSchema } = require("../../src/modules/report/contracts.ts");
const feature = (id, text) => ({ id, text, sourceIds: ["P1"], type: "CORE", attributionStatus: "UNRESOLVED" });
const base = () => ({ sourceIds: ["P1"], sourceBlocks: [{ id: "P1", text: "共同控制器。包覆层采用氧化物或磷酸盐。正极屏障和负极SEI配合使用。", locator: "段落1" }],
 features: [feature("F1", "共同控制器"), feature("F2", "氧化物包覆层"), feature("F3", "磷酸盐包覆层")],
 schemeGroups: [], memberships: [], relations: [], alternatives: [{ id: "ALT1", featureIds: ["F2", "F3"], sourceIds: ["P1"] }], targets: [], commonKnowledge: [] });
const resolution = (status, options = []) => ({ items: [{ id: "ALT1", status, reason: "核对原文", sourceId: "P1", quote: "包覆层采用氧化物或磷酸盐", options }] });
const options = [{ label: "氧化物", featureIds: ["F2"] }, { label: "磷酸盐", featureIds: ["F3"] }];
test("明确局部替代分开形成方案，共同部分保留且不混合互斥项", async () => {
 const result = await prepareBranchTargets(base(), async (_p, schema) => schema.parse(resolution("ALTERNATIVES", options)));
 assert.deepEqual(result.structure.targets.map(t => t.featureIds), [["F1", "F2"], ["F1", "F3"]]);
 assert.deepEqual(result.pendingParts, []);
});
test("组合关系不明确或引用伪造时仅挂起相关部分，共同部分继续", async () => {
 for (const quote of ["核对失败", "包覆层采用氧化物或磷酸盐"]) {
  const result = await prepareBranchTargets(base(), async (_p, schema) => schema.parse({ items: [{ ...resolution("UNCERTAIN").items[0], quote }] }));
  assert.deepEqual(result.structure.targets[0].featureIds, ["F1"]); assert.equal(result.scopes[0].partial, true);
  assert.deepEqual(result.pendingParts[0].featureIds, ["F2", "F3"]);
 }
});
test("方案范围和局部待核对事项写入历史状态时不会丢失", async () => {
 const result = await prepareBranchTargets(base(), async (_p, schema) => schema.parse(resolution("UNCERTAIN")));
 const saved = reportWorkflowContextSchema.shape.classificationV2.parse({ outputs: [], evidence: [], branchScopes: result.scopes, pendingParts: result.pendingParts, reusedFeatureCount: 1 });
 assert.equal(saved.branchScopes[0].partial, true);
 assert.deepEqual(saved.pendingParts[0].featureIds, ["F2", "F3"]);
 assert.equal(saved.reusedFeatureCount, 1);
});
test("不同位置的配合结构被纠正为共存后，全部继续分析", async () => {
 const result = await prepareBranchTargets(base(), async (_p, schema) => schema.parse({ items: [{ ...resolution("COEXIST").items[0], quote: "正极屏障和负极SEI配合使用" }] }));
 assert.deepEqual(result.structure.targets[0].featureIds, ["F1", "F2", "F3"]);
 assert.deepEqual(result.pendingParts, []);
});
test("独立完整方案分别评价，不因COMMON标签错误而把两套方案混合", async () => {
 const input = base(); input.alternatives = [];
 input.schemeGroups = ["G1", "G2"].map(id => ({ id, description: id, sourceIds: ["P1"], reviewStatus: "PENDING" }));
 input.memberships = [["F1", "G1"], ["F1", "G2"], ["F2", "G1"], ["F3", "G2"]].map(([featureId, schemeGroupId]) => ({ featureId, schemeGroupId, role: "COMMON", sourceIds: ["P1"] }));
 const result = await prepareBranchTargets(input, async (_p, schema) => schema.parse({ items: [{ ...resolution("INDEPENDENT_SCHEMES", options).items[0], id: "SCHEMES" }] }));
 assert.deepEqual(result.structure.targets.map(t => t.featureIds), [["F1", "F2"], ["F1", "F3"]]);
});
test("模型核实失败时仍保留明确的共同技术部分，不伪造分支关系", async () => {
 const result = await prepareBranchTargets(base(), async () => { throw new Error("模型超时"); });
 assert.deepEqual(result.structure.targets[0].featureIds, ["F1"]);
 assert.deepEqual(result.pendingParts[0].featureIds, ["F2", "F3"]);
});
test("局部替换不能顺便删除厚度等技术限定", async () => {
 const input = base(); input.alternatives = [];
 input.features = [feature("F1", "共同控制器"), feature("F2", "包覆层采用氧化物或磷酸盐，厚度5nm")];
 input.sourceBlocks[0].text += input.features[1].text;
 const result = await prepareBranchTargets(input, async (_p, schema) => schema.parse({ items: [{ id: "LOCAL-F2", status: "ALTERNATIVES", reason: "材料选择", sourceId: "P1", quote: input.features[1].text, localChoice: { replaceText: "氧化物或磷酸盐，厚度5nm", terms: ["氧化物", "磷酸盐"] } }] }));
 assert.deepEqual(result.structure.targets[0].featureIds, ["F1"]);
 assert.equal(result.pendingParts.length, 1);
});
test("单条特征内部的材料替换保留其他限定和关系，不制造无依据材料", async () => {
 const input = base(); input.alternatives = [];
 input.features = [feature("F1", "共同控制器"), feature("F2", "包覆层采用氧化物或磷酸盐，厚度5nm")];
 input.sourceBlocks[0].text += "包覆层采用氧化物或磷酸盐，厚度5nm。";
 input.relations = [{ id: "R1", fromId: "F1", toId: "F2", description: "配合", sourceIds: ["P1"] }];
 const result = await prepareBranchTargets(input, async (_p, schema) => schema.parse({ items: [{ id: "LOCAL-F2", status: "ALTERNATIVES", reason: "材料可选", sourceId: "P1", quote: "包覆层采用氧化物或磷酸盐，厚度5nm", localChoice: { replaceText: "氧化物或磷酸盐", terms: ["氧化物", "磷酸盐"] } }] }));
 assert.equal(result.structure.targets.length, 2);
 assert.deepEqual(result.structure.features.slice(-2).map(f => f.text), ["包覆层采用氧化物，厚度5nm", "包覆层采用磷酸盐，厚度5nm"]);
 assert.ok(result.structure.targets.every(t => t.relationIds.length === 1));
});
test("共同证据只提取一次并复用，各方案仍分别核查技术关系和结论", async () => {
 const plan = await prepareBranchTargets(base(), async (_p, schema) => schema.parse(resolution("ALTERNATIVES", options)));
 let factCalls = 0, decisions = 0;
 const output = await classifyTargetsV2(plan.structure, [{ id: "D1", pubDate: "", claims: "控制器与包覆层", description: "完整实施方案", drawings: "" }], async (prompt, schema) => {
  if (prompt.startsWith("共同特征已提取") || prompt.startsWith("共同特征")) {
   factCalls++; return schema.parse({ matches: [{ id: "F1", status: "EXPLICIT", evidenceIds: ["D1:claims:1"] }] });
  }
  decisions++;
  const local = prompt.includes('"featureIds":["F1","F2"]') ? "F2" : "F3";
  return schema.parse({ result: "X_NOVELTY_CANDIDATE", sameSolution: true, relationshipsPreserved: true, reason: "当前方案完整公开", evidenceIds: ["D1:claims:1"], missingInformation: [], matches: [{ id: local, status: "EXPLICIT", evidenceIds: ["D1:claims:1"] }], relationMatches: [] });
 }, { evaluateDraftTargets: true, reuseFacts: true });
 assert.equal(factCalls, 1); assert.equal(decisions, 2);
 assert.equal(output.reusedFeatureCount, 1);
 assert.ok(output.outputs.every(o => o.decisions[0].result === "X_NOVELTY_CANDIDATE" && o.disclosureMatrix.some(m => m.id === "F1")));
});
