require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  evaluateEnforceability,
  enforceabilityModelSchema,
  pendingEnforceability,
  enforceabilityRules,
} = require("../../src/modules/report/domain/enforceability-policy.ts");
const {
  assessReportEnforceability,
} = require("../../src/modules/report/server/services/enforceability-assessment/service.ts");
const {
  buildConfirmedReportEvaluation,
} = require("../../src/modules/report/domain/evaluation-confirmation.ts");
const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
const { formatEvaluationSummary } = require("../../src/modules/report/domain/evaluation-summary.ts");
const text =
  "车载结构，驾驶员可感受的控制，自动泊车及避障，需测试检测的电路，厂内工艺工装、岛式工厂、设计方法、非车辆标定方法，技术宣传热点，普通功能宣传。";
const sources = [{ id: "S", text }];
const unit = (types, extra = {}) => ({
  featureId: "F1",
  uncertain: false,
  facts: types.map((type) => ({ type, sourceId: "S", quote: text })),
  ...extra,
});

test("系统维权性待复核时可保存人工选择并用于评级和报告，材料变化后需重新选择", () => {
  const { reportEvaluationFactsSchema, reportEvaluationDraftSchema, restoreReportEvaluationDraft, buildConfirmedReportEvaluation } = require("../../src/modules/report/domain/evaluation-confirmation.ts");
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const { pendingEnforceability } = require("../../src/modules/report/domain/enforceability-policy.ts");
  const pending = pendingEnforceability("source-a", "使用场景不明确或引用无法回查。");
  const draft = { proposalName: "方案", isUsedOnProduct: false, isStandardEssentialPatent: true, manualEnforceability: "低", manualEnforceabilitySourceHash: "source-a" };
  const basis = [{ name: "整体", hasXDocument: false, yDocumentCount: 0, yCombinationObvious: false, isCommonKnowledgeOrObvious: false, relatedADocumentCount: 5 }];
  assert.deepEqual(restoreReportEvaluationDraft({ evaluationDraft: reportEvaluationDraftSchema.parse(draft) }), draft);
  assert.deepEqual(restoreReportEvaluationDraft({ evaluationConfirmation: reportEvaluationFactsSchema.parse(draft) }), draft);
  const evaluation = buildConfirmedReportEvaluation(reportEvaluationFactsSchema.parse(draft), basis, pending);
  assert.equal(evaluation.authorizationProspect, "中");
  assert.equal(evaluation.usageProspect, "高");
  assert.equal(evaluation.proposalGrade, "B");
  assert.equal(evaluation.applicationType, "发明");
  assert.match(evaluation.ruleTrace[0], /用户选择/);
  assert.equal(buildReportData({ disclosure: { inventionName: "方案" }, evaluationConfirmation: draft, enforceabilityAssessment: pending, evaluation, classifications: [] }).enforceability, "低");
  assert.equal(buildConfirmedReportEvaluation(draft, basis, pendingEnforceability("source-b")).proposalGrade, "待复核");
  assert.equal(buildConfirmedReportEvaluation(draft, basis, { ...pending, status: "ASSESSED", value: "无", reason: "厂内使用" }).ruleTrace[0].includes("维权性：无"), true);
});
const evaluate = (types) =>
  evaluateEnforceability({ units: [unit(types)] }, sources, ["F1"], "hash");

for (const fact of [
  "VEHICLE_STRUCTURE",
  "DRIVER_PERCEIVABLE_CONTROL",
  "AUTO_PARKING_OR_AVOIDANCE",
])
  test(`${fact} → 高`, () => assert.equal(evaluate([fact]).value, "高"));
for (const fact of [
  "PROCESS_TOOLING",
  "DESIGN_METHOD",
  "OFF_VEHICLE_TEST_CALIBRATION",
  "FACTORY_ONLY",
])
  test(`${fact} → 无`, () => assert.equal(evaluate([fact]).value, "无"));
for (const fact of ["TEST_REQUIRED_CONTROL", "OTHER"])
  test(`${fact} → 低`, () => assert.equal(evaluate([fact]).value, "低"));

test("岛式工厂不因工艺工装或厂内使用判无，也不自动判高", () => {
  assert.equal(
    evaluate(["PROCESS_TOOLING", "FACTORY_ONLY", "ISLAND_FACTORY"]).value,
    "低",
  );
  assert.equal(evaluate(["ISLAND_FACTORY", "DESIGN_METHOD"]).value, "无");
});

test("有技术宣传依据的无类方案改判低，纯功能宣传不适用", () => {
  assert.equal(evaluate(["FACTORY_ONLY", "TECHNICAL_PUBLICITY"]).value, "低");
  assert.equal(
    evaluate(["FACTORY_ONLY", "TECHNICAL_PUBLICITY", "FUNCTION_ONLY_PUBLICITY"])
      .value,
    "无",
  );
  const r = {
    units: [
      unit(["FACTORY_ONLY", "TECHNICAL_PUBLICITY"], {
        facts: [
          { type: "FACTORY_ONLY", sourceId: "S", quote: "厂内" },
          { type: "TECHNICAL_PUBLICITY", sourceId: "S", quote: "电路" },
        ],
      }),
    ],
  };
  assert.equal(
    evaluateEnforceability(r, sources, ["F1"], "hash").value,
    "待复核",
  );
  assert.equal(
    evaluateEnforceability(r, sources, ["F1"], "hash", ["电路"]).value,
    "低",
  );
});

test("无效引用、遗漏、重复、事实冲突及仅宣传信息不默认判低或高", () => {
  assert.equal(
    evaluateEnforceability(
      { units: [unit(["OTHER"], { uncertain: true })] },
      sources,
      ["F1"],
      "h",
    ).value,
    "待复核",
  );
  assert.equal(
    evaluateEnforceability(
      {
        units: [
          unit(["OTHER"], {
            facts: [
              {
                type: "VEHICLE_STRUCTURE",
                sourceId: "fake",
                quote: "编造内容",
              },
            ],
          }),
        ],
      },
      sources,
      ["F1"],
      "h",
    ).value,
    "待复核",
  );
  assert.equal(
    evaluateEnforceability(
      { units: [unit(["OTHER"])] },
      sources,
      ["F1", "F2"],
      "h",
    ).value,
    "待复核",
  );
  assert.equal(
    evaluateEnforceability(
      { units: [unit(["OTHER"]), unit(["OTHER"])] },
      sources,
      ["F1", "F2"],
      "h",
    ).value,
    "待复核",
  );
  assert.equal(evaluate(["VEHICLE_STRUCTURE", "FACTORY_ONLY"]).value, "待复核");
  assert.equal(evaluate(["FUNCTION_ONLY_PUBLICITY"]).value, "待复核");
});

test("多项技术均有充分依据时按可取证方案汇总，存在未确认项则待复核", () => {
  const a = unit(["VEHICLE_STRUCTURE"]),
    b = unit(["DESIGN_METHOD"], { featureId: "F2" });
  assert.equal(
    evaluateEnforceability({ units: [a, b] }, sources, ["F1", "F2"], "h").value,
    "高",
  );
  b.uncertain = true;
  assert.equal(
    evaluateEnforceability({ units: [a, b] }, sources, ["F1", "F2"], "h").value,
    "待复核",
  );
});

test("服务识别技术事实、核验引用后由程序评级，缓存与方案内容及规则关联", async () => {
  const state = {
    disclosure: {
      technicalSolution: "控制器实现自动泊车与避障。",
      protectionPoints: "",
      backgroundTechnology: "厂内工装背景不应传入",
    },
  };
  let calls = 0;
  const generate = async (prompt, schema) => {
    calls++;
    assert.ok(!prompt.includes("厂内工装背景不应传入"));
    assert.ok(prompt.includes("驾驶员操作车辆"));
    return schema.parse({
      units: [
        {
          featureId: "SCHEME",
          uncertain: false,
          facts: [
            {
              type: "AUTO_PARKING_OR_AVOIDANCE",
              sourceId: "SOLUTION",
              quote: "控制器实现自动泊车与避障。",
            },
          ],
        },
      ],
    });
  };
  const result = await assessReportEnforceability(state, generate);
  assert.equal(result.value, "高");
  await assessReportEnforceability(
    { ...state, enforceabilityAssessment: result },
    generate,
  );
  assert.equal(calls, 1);
  await assessReportEnforceability(
    {
      ...state,
      disclosure: { technicalSolution: "控制器实现自动泊车与避障。新方案" },
      enforceabilityAssessment: result,
    },
    generate,
  );
  assert.equal(calls, 2);
  assert.match(enforceabilityRules, /仅为仿真或设计流程/);
  assert.match(enforceabilityRules, /FUNCTION_ONLY_PUBLICITY/);
});

test("服务失败保持待复核，不让客户端高评级覆盖系统结果", async () => {
  const state = {
    disclosure: { technicalSolution: "需测试才能获取的电路控制。" },
  };
  const pending = await assessReportEnforceability(state, async () => {
    throw new Error("model failed");
  });
  assert.equal(pending.value, "待复核");
  const basis = [
    {
      name: "整体",
      hasXDocument: false,
      yDocumentCount: 0,
      yCombinationObvious: false,
      isCommonKnowledgeOrObvious: false,
      relatedADocumentCount: 0,
    },
  ];
  const facts = {
    proposalName: "方案",
    isUsedOnProduct: true,
    isStandardEssentialPatent: false,
    enforceability: "高",
  };
  const result = buildConfirmedReportEvaluation(facts, basis, {
    ...pendingEnforceability("h"),
    status: "ASSESSED",
    value: "无",
    reason: "厂内使用",
  });
  assert.equal(result.usageProspect, "无");
  assert.equal(result.proposalGrade, "不通过");
  const review = buildConfirmedReportEvaluation(facts, basis, pending);
  assert.equal(review.usageProspect, "待复核");
  assert.equal(review.proposalGrade, "待复核");
  assert.equal(review.manualReviewRequired, true);
  const data = buildReportData({ disclosure: { inventionName: "方案" }, evaluationConfirmation: facts, enforceabilityAssessment: { ...pending, status: "ASSESSED", value: "无", reason: "厂内使用" }, evaluation: result, classifications: [] });
  assert.equal(data.enforceability, "无");
  assert.match(formatEvaluationSummary(data).usageLine, /取证难易-无法取证/);
  const pendingData = buildReportData({ disclosure: { inventionName: "方案" }, evaluationConfirmation: facts, enforceabilityAssessment: pending, evaluation: review, classifications: [] });
  assert.match(formatEvaluationSummary(pendingData).usageLine, /取证难易-待复核/);
});
