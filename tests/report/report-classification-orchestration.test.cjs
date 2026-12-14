require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { classifyTargetsV2 } = require("../../src/modules/report/server/classification-v2.ts");

const structure = { features: [{ id: "F1", text: "控制支路", type: "CORE", sourceIds: ["P1"], attributionStatus: "ASSIGNED" }], relations: [], schemeGroups: [], memberships: [], alternatives: [], sourceIds: ["P1"], targets: [{ id: "T1", kind: "DRAFT_TARGET", featureIds: ["F1"], relationIds: [], confirmationStatus: "CONFIRMED", referenceDate: "2026-01-01" }] };
const refs = [{ id: "D1", pubDate: "2024-01-01", claims: "控制支路结构", description: "实施方式一", drawings: "" }, { id: "D2", pubDate: "2023-01-01", claims: "反馈控制支路", description: "实施方式二", drawings: "" }];

test("按对象先X后Y，组合成员和证据均绑定实际文献", async () => {
  let calls = 0;
  const result = await classifyTargetsV2(structure, refs, async (prompt, schema) => {
    calls++;
    if (calls < 3) { assert.match(prompt, /阶段X/); return schema.parse({ result: "NOT_X", evidenceIds: [], reason: "不完整", missingInformation: [], inventiveStepAssessment: "NOT_SUPPORTED_WITHIN_SCOPE", inventiveStepReason: "依据已提供材料", matches: [{ id: "F1", status: "NOT_FOUND", evidenceIds: [] }], relationMatches: [] }); }
    assert.match(prompt, /阶段Y/);
    return schema.parse({ result: "Y_COMBINATION_CANDIDATE", evidenceIds: ["D1:claims:1", "D2:claims:1"], reason: "存在技术启示", missingInformation: [], closestDocumentId: "D1", motivation: "解决相同具体问题", distinguishingFeatureIds: ["F1"], actualTechnicalProblem: "改善支路控制", obstacles: [] });
  });
  assert.equal(calls, 3);
  assert.equal(result.outputs[0].decisions.at(-1).result, "Y_COMBINATION_CANDIDATE");
  assert.deepEqual(result.outputs[0].evaluatedPairs, ["D1|D2"]);
});

test("缺少全文时不调用模型也不强制分类", async () => {
  let calls = 0;
  const output = await classifyTargetsV2(structure, refs.map(r => ({ ...r, claims: "", description: "", drawings: "" })), async () => { calls++; throw new Error("不应调用"); });
  assert.equal(calls, 0);
  assert.ok(output.outputs[0].decisions.every(item => item.result === "UNCERTAIN"));
});

test("缺少参考日或公开日、公开日在后时仍执行模型分类且不传递参考日", async () => {
  for (const referenceDate of [undefined, "2026-01-01"]) {
    for (const pubDate of ["", "2030-01-01"]) {
      let calls = 0;
      const output = await classifyTargetsV2({ ...structure, targets: [{ ...structure.targets[0], referenceDate }] }, [{ ...refs[0], pubDate }], async (prompt, schema) => {
        calls++;
        assert.doesNotMatch(prompt, /"referenceDate"/);
        return schema.parse({ result: "X_NOVELTY_CANDIDATE", evidenceIds: ["D1:claims:1"], reason: "同一结构", missingInformation: [], sameSolution: true, relationshipsPreserved: true, matches: [{ id: "F1", status: "EXPLICIT", evidenceIds: ["D1:claims:1"] }], relationMatches: [] });
      });
      assert.equal(calls, 1);
      assert.equal(output.outputs[0].decisions[0].result, "X_NOVELTY_CANDIDATE");
    }
  }
});

test("用户确认的未定位来源仍在分类结果中明确提示", async () => {
  const output = await classifyTargetsV2({ ...structure, features: [{ ...structure.features[0], sourceStatus: "UNLOCATED", reviewStatus: "CONFIRMED" }], targets: [{ ...structure.targets[0], referenceDate: undefined }] }, refs, async () => { throw new Error("不应调用"); });
  assert.match(output.outputs[0].sourceWarnings[0], /不能视为原文证据已核实/);
});

test("模型引用未输入证据时结果保留不确定", async () => {
  const output = await classifyTargetsV2(structure, refs.slice(0, 1), async (_prompt, schema) => schema.parse({ result: "X_NOVELTY_CANDIDATE", evidenceIds: ["编造"], reason: "匹配", missingInformation: [], sameSolution: true, relationshipsPreserved: true }));
  assert.equal(output.outputs[0].decisions[0].result, "UNCERTAIN");
});

test("X创造性接受用户已核对的公知常识，不依据公开日筛除", async () => {
  const input = { ...structure, commonKnowledge: [{ id: "K1", title: "技术手册", locator: "第10页", text: "反馈控制知识", publicationDate: "2020-01-01", confirmed: true }] };
  const generate = async (_prompt, schema) => schema.parse({ result: "X_INVENTIVENESS_CANDIDATE", evidenceIds: ["D1:claims:1"], commonKnowledgeEvidenceIds: ["K1"], distinguishingFeatureIds: ["F1"], actualTechnicalProblem: "改善控制", reason: "单篇与公知常识", missingInformation: [], matches: [{ id: "F1", status: "PARTIAL", evidenceIds: ["D1:claims:1"] }], relationMatches: [] });
  const accepted = await classifyTargetsV2(input, refs.slice(0, 1), generate);
  assert.equal(accepted.outputs[0].decisions[0].result, "X_INVENTIVENESS_CANDIDATE");
  for (const publicationDate of [undefined, "2027-01-01"]) {
    const accepted = await classifyTargetsV2({ ...input, commonKnowledge: [{ ...input.commonKnowledge[0], publicationDate }] }, refs.slice(0, 1), generate);
    assert.equal(accepted.outputs[0].decisions[0].result, "X_INVENTIVENESS_CANDIDATE");
  }
  const rejected = await classifyTargetsV2({ ...input, commonKnowledge: [{ ...input.commonKnowledge[0], confirmed: false }] }, refs.slice(0, 1), generate);
  assert.equal(rejected.outputs[0].decisions[0].result, "UNCERTAIN");
});

test("三篇文献组合可单独形成Y候选，不把未分析组合当作否定", async () => {
  const third = { id: "D3", pubDate: "2022-01-01", claims: "第三项结构", description: "实施方式三", drawings: "" };
  let calls = 0;
  const result = await classifyTargetsV2(structure, [...refs, third], async (_prompt, schema) => {
    calls++;
    if (calls <= 3) return schema.parse({ result: "NOT_X", evidenceIds: [], reason: "未完整公开", missingInformation: [], inventiveStepAssessment: "NOT_SUPPORTED_WITHIN_SCOPE", inventiveStepReason: "现有范围", matches: [{ id: "F1", status: "NOT_FOUND", evidenceIds: [] }], relationMatches: [] });
    if (calls <= 6) return schema.parse({ result: "COMBINATION_NOT_SUPPORTED", evidenceIds: [], reason: "未发现启示", missingInformation: [] });
    return schema.parse({ result: "Y_COMBINATION_CANDIDATE", evidenceIds: ["D1:claims:1", "D2:claims:1", "D3:claims:1"], reason: "三篇存在具体启示", missingInformation: [], closestDocumentId: "D1", motivation: "共同解决问题", distinguishingFeatureIds: ["F1"], actualTechnicalProblem: "改善支路控制", obstacles: [] });
  });
  assert.equal(result.outputs[0].decisions.at(-1).result, "Y_COMBINATION_CANDIDATE");
  assert.equal(result.outputs[0].decisions.at(-1).documentIds.length, 3);
  assert.equal(result.outputs[0].truncated, false);
});
