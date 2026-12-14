require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { ChatOpenAI } = require("@langchain/openai");
const { classifyDocumentsRelevance, compareDocumentsEvidence } = require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
const { evidenceBlocks, hydrateEvidence, compactEvidenceForModel } = require("../../src/modules/report/server/services/document-relevance-classification/evidence-reliability.ts");
const { withPreparationCheckpointScope } = require("../../src/infrastructure/ai/preparation-checkpoint.ts");
const { withClassificationProgress } = require("../../src/modules/report/server/classification-progress.ts");
const { withClassificationModelSlot } = require("../../src/modules/report/server/services/document-relevance-classification/model-capacity.ts");
const { runCancellableOperation, cancelOperation } = require("../../src/infrastructure/operations/cancellation.ts");

const features = [{ id: "F1", text: "温度传感器采集温度", importance: "KEY", isInnovation: false }];
const refs = ["D1", "D2", "D3"].map(id => ({ id, abstract: "温控", claims: "温度传感器采集温度。", description: "", drawings: "", availableSections: ["claims"] }));
const reply = value => ({ content: JSON.stringify(value), response_metadata: { finish_reason: "stop" } });
const facts = reference => ({ documents: [{ id: reference.id, confidence: "高", materiallyRelevant: true, sameCoherentSolution: true,
  relationshipsPreserved: true, sequencePreserved: true, parameterLimitsPreserved: true, reviewNote: "已阅读全文",
  disclosures: [{ featureId: "F1", disclosureStatus: "EXPLICIT", evidenceIds: [evidenceBlocks([reference], 300)[0].id] }], relationDisclosures: [] }], combinations: [] });
const analyze = (references = refs, targetFeatures = features) => classifyDocumentsRelevance("温度传感器采集温度并向温控模块提供温度反馈的完整技术方案", references, undefined,
  new Map(references.map(r => [r.id, { id: r.id, proceed: true, reason: "直接核查", matchedFeatureIds: [] }])), targetFeatures);
async function mockModels(action, overrides = {}) {
  const original = ChatOpenAI.prototype.invoke, calls = [], evidenceCalls = [];
  let active = 0, peak = 0;
  ChatOpenAI.prototype.invoke = async function(prompt, options) {
    prompt = String(prompt); calls.push(prompt);
    if (prompt.includes("你是专利技术特征证据提取员")) {
      const metadata = JSON.parse(prompt.split("对比文献元数据：")[1].split("\n")[0]);
      assert.equal(metadata.length, 1, "首轮不发送整批文献");
      const reference = refs.find(r => r.id === metadata[0].id);
      evidenceCalls.push(reference.id); active++; peak = Math.max(peak, active);
      try { await new Promise(resolve => setTimeout(resolve, 10)); return reply(await (overrides.extract?.(reference, prompt, options) || facts(reference))); }
      finally { active--; }
    }
    if (prompt.includes("你是证据局部修复员") && overrides.repair) return reply(await overrides.repair(prompt));
    if (prompt.includes("你是跨文献结合依据提取员")) return reply(overrides.combinations ? await overrides.combinations(prompt) : { analysisComplete: true, combinations: [] });
    if (prompt.includes("你是专利类型判断智能体 B")) {
      const ids = JSON.parse(prompt.split("输入文献 ID：")[1].split("\n")[0]);
      if (overrides.decide) return reply(await overrides.decide(ids, prompt));
      return reply({ relationships: ids.map(documentId => ({ documentId, relation: "X", judgmentPath: "X_NOVELTY", combinationDocumentIds: [], reason: "同一方案完整公开" })) });
    }
    if (prompt.includes("你是专利关系复核智能体 C")) {
      const ids = JSON.parse(prompt.split("输入文献 ID：")[1].split("\n")[0]);
      if (overrides.verify) return reply(await overrides.verify(ids, prompt));
      return reply({ verdicts: ids.map(documentId => ({ documentId, answer: "yes" })) });
    }
    throw new Error("非预期模型阶段");
  };
  try { await action({ calls, evidenceCalls, peak: () => peak }); }
  finally { ChatOpenAI.prototype.invoke = original; }
}

test("首轮逐篇读取全部全文，峰值并发受限，组合统一核查后再B/C", async () => {
  const progress = [];
  await mockModels(async ({ calls, evidenceCalls, peak }) => {
    const result = await withClassificationProgress(async event => { progress.push(event); }, () => analyze());
    assert.deepEqual(result.map(r => r.category), ["X", "X", "X"]);
    assert.deepEqual(evidenceCalls, ["D1", "D2", "D3"]); assert.equal(peak(), 2);
    assert.deepEqual(progress.filter(p => p.phase === "evidence").map(p => p.completed), [0, 1, 2, 3]);
    const combined = calls.findIndex(p => p.includes("你是跨文献结合依据提取员"));
    assert.ok(combined > calls.findLastIndex(p => p.includes("你是专利技术特征证据提取员")));
    assert.ok(calls[combined].includes("D1") && calls[combined].includes("D3"));
    assert.ok(calls.findIndex(p => p.includes("智能体 B")) > combined);
  });
});

test("证据契约校验数组和布尔值，格式重试只重做失败文献及失败组合", async () => {
  const previousMode = process.env.AI_STRUCTURED_OUTPUT_MODE;
  process.env.AI_STRUCTURED_OUTPUT_MODE = "json_object";
  let documentAttempts = 0, combinationAttempts = 0;
  try {
    await mockModels(async ({ evidenceCalls }) => {
      const result = await analyze(refs.slice(0, 2));
      assert.deepEqual(result.map(row => row.category), ["X", "X"]);
      assert.deepEqual(evidenceCalls, ["D1", "D2", "D2"]);
      assert.equal(combinationAttempts, 2);
    }, {
      extract: (reference, prompt, options) => {
        assert.equal(options.response_format.type, "json_object");
        assert.match(prompt, /JSON Schema.*"evidenceIds":\{"type":"array"/u);
        const value = facts(reference);
        if (reference.id === "D1") {
          value.documents[0].backgroundEvidence = [{ evidenceIds: ["ED2:claims:0"] }];
          return value;
        }
        if (++documentAttempts === 1) value.documents[0].disclosures[0].evidenceIds = "ED2:claims:0";
        else assert.match(prompt, /上次输出未通过格式校验/);
        return value;
      },
      combinations: prompt => {
        if (++combinationAttempts === 1) return { analysisComplete: "true", combinations: [] };
        assert.match(prompt, /上次输出未通过格式校验/);
        return { analysisComplete: true, unresolvedIssues: [], combinations: [] };
      },
    });
  } finally {
    if (previousMode === undefined) delete process.env.AI_STRUCTURED_OUTPUT_MODE;
    else process.env.AI_STRUCTURED_OUTPUT_MODE = previousMode;
  }
});

test("持续字段格式错误会保留待复核，其他有证据的单篇结论仍可确认", async () => {
  await mockModels(async ({ evidenceCalls }) => {
    const result = await analyze(refs.slice(0, 2));
    assert.equal(result[0].category, "X");
    assert.equal(result[1].category, "REVIEW_REQUIRED");
    assert.match(result[1].reviewNote, /模型证据字段未通过格式校验/);
    assert.deepEqual(evidenceCalls, ["D1", "D2", "D2"]);
  }, { extract: reference => reference.id === "D2" ? { documents: "D2" } : facts(reference) });
});

test("超时只影响单篇，重试复用已校验事实；材料变化只使相关篇缓存失效", async () => {
  const originalCwd = process.cwd(), directory = fs.mkdtempSync(path.join(os.tmpdir(), "report-facts-"));
  process.chdir(directory);
  let fail = true;
  try { await mockModels(async ({ evidenceCalls }) => {
    const run = references => withPreparationCheckpointScope("test-owner", () => analyze(references));
    let result = await run(refs.slice(0, 2));
    assert.equal(result[0].category, "X"); assert.equal(result[1].category, "REVIEW_REQUIRED");
    assert.deepEqual(evidenceCalls, ["D1", "D2"]);
    fail = false; result = await run(refs.slice(0, 2));
    assert.deepEqual(result.map(r => r.category), ["X", "X"]);
    assert.deepEqual(evidenceCalls, ["D1", "D2", "D2"], "不重提成功的D1");
    await run([{ ...refs[0], description: "新增的实施细节" }, refs[1]]);
    assert.deepEqual(evidenceCalls, ["D1", "D2", "D2", "D1"]);
  }, { extract: reference => { if (reference.id === "D2" && fail) throw Object.assign(new Error("request timed out"), { name: "TimeoutError" }); return facts(reference); } }); }
  finally { process.chdir(originalCwd); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("方案归属未定时保存逐项原文，失败文献独立重试，跳过组合和B/C", async () => {
  const originalCwd = process.cwd(), directory = fs.mkdtempSync(path.join(os.tmpdir(), "report-unscoped-facts-"));
  process.chdir(directory);
  let fail = true;
  const unavailable = { ...refs[2], claims: "", availableSections: [] };
  try {
    await mockModels(async ({ calls, evidenceCalls }) => {
      const run = () => withPreparationCheckpointScope("unscoped-facts", () =>
        compareDocumentsEvidence("温度检测方案", [refs[0], refs[1], unavailable], features, [], "方案归属待核对"));
      const first = await run();
      assert.equal(first[0].category, "REVIEW_REQUIRED");
      assert.deepEqual(first[0].riskFlags, ["SCHEME_SCOPE_UNRESOLVED"]);
      assert.match(first[0].featureMappings[0].referenceDisclosure, /权利要求原文：温度传感器采集温度/);
      assert.equal(first[0].metrics, undefined);
      assert.match(first[1].conclusion, /模型请求超时/);
      assert.match(first[2].conclusion, /缺少可用于核验/);
      fail = false;
      const second = await run();
      assert.deepEqual(second[0], first[0]);
      assert.equal(second[1].featureMappings[0].assessment, "已披露");
      assert.deepEqual(evidenceCalls, ["D1", "D2", "D2"]);
      assert.equal(calls.length, evidenceCalls.length);
    }, { extract: (reference, prompt) => {
      assert.match(prompt, /按编号独立核对/u);
      if (reference.id === "D2" && fail) throw new Error("request timed out");
      return facts(reference);
    } });
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("引用编号拒绝跨文献和非连续片段，不能借自造正文绕过校验", () => {
  const references = [{ ...refs[0], claims: "甲".repeat(901) }, refs[1]], blocks = evidenceBlocks(references, 300);
  for (const evidenceIds of [[blocks.at(-1).id], [blocks[0].id, blocks[2].id], ["虚构编号"]]) {
    const raw = hydrateEvidence({ documents: [{ id: "D1", disclosures: [{ featureId: "F1", evidenceIds, evidenceText: references[0].claims }] }] }, references, blocks);
    assert.equal(raw.documents[0].disclosures[0].evidenceText, "");
  }
  const raw = hydrateEvidence({ documents: [{ id: "D1", disclosures: [{ evidenceIds: [blocks[0].id, blocks[1].id] }] }] }, references, blocks);
  assert.equal(raw.documents[0].disclosures[0].evidenceText, references[0].claims.slice(0, 600));
});

test("B/C引用字典去重但保留所有正文及引用关系", () => {
  const text = "完整可核验原文".repeat(50), input = { documents: [{ disclosures: [{ evidenceText: text }, { evidenceText: text }] }] };
  const compact = compactEvidenceForModel(input);
  assert.equal(compact.quotes.length, 1); assert.equal(compact.quotes[0].text, text);
  assert.deepEqual(compact.facts.documents[0].disclosures, [{ quoteId: "Q0" }, { quoteId: "Q0" }]);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(input).length);
});

test("同篇部分披露的两处来源分别引用，不会阻断其他文献的组合核查", async () => {
  const reference = { ...refs[0], description: "温度检测信号反馈到控制器。" };
  await mockModels(async ({ calls }) => {
    const result = await analyze([reference, refs[1]]);
    assert.deepEqual(result.map(row => row.category), ["A", "A"]);
    assert.equal(result[0].metrics.coverageRate, 0);
    assert.equal(result[0].featureMappings[0].assessment, "部分披露");
    assert.match(result[0].featureMappings[0].referenceDisclosure, /说明书补充原文：温度检测信号反馈到控制器/);
    assert.ok(calls.some(prompt => prompt.includes("你是跨文献结合依据提取员") && prompt.includes(reference.description)));
    assert.ok(!calls.some(prompt => prompt.includes("你是证据局部修复员")));
  }, {
    extract: current => {
      const data = facts(current);
      if (current.id === reference.id) data.documents[0].disclosures[0] = {
        featureId: "F1", disclosureStatus: "PARTIAL", evidenceIds: evidenceBlocks([reference], 300).map(block => block.id),
      };
      return data;
    },
    decide: ids => ({ relationships: ids.map(documentId => ({
      documentId, relation: "A", judgmentPath: "A_BACKGROUND", combinationDocumentIds: [],
      xNoveltyEvaluated: true, xInventivenessEvaluated: true, yEvaluated: true,
      analysisScope: "两篇温控文献及其组合", aRelevanceReason: "两者都采用温度检测", reason: "两者都采用温度检测",
      yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "无支持组合" },
    })) }),
  });
});

test("跨来源完整披露及跨文献部分披露仍须拒绝", () => {
  const references = [{ ...refs[0], description: "独立的说明书内容" }, refs[1]];
  const blocks = evidenceBlocks(references, 300);
  for (const [disclosureStatus, evidenceIds] of [
    ["EXPLICIT", [blocks[0].id, blocks[1].id]],
    ["PARTIAL", [blocks[0].id, blocks[2].id]],
    ["PARTIAL", [blocks[0].id, "虚构编号"]],
  ]) {
    const raw = hydrateEvidence({ documents: [{ id: "D1", disclosures: [{ featureId: "F1", disclosureStatus, evidenceIds }] }] }, references, blocks);
    assert.equal(raw.documents[0].disclosures[0].evidenceText, "");
    assert.equal(raw.documents[0].disclosures[0].supplementalEvidence, undefined);
  }
});

test("补做缺失项时沿用首轮片段编号，并保留已经通过的特征", async () => {
  const originalQuote = "温度传感器采集温度。";
  const repairQuote = "反馈信号送入温控模块。";
  const reference = { ...refs[0], claims: originalQuote + "甲".repeat(300 - originalQuote.length) + repairQuote };
  const secondFeature = { id: "F2", text: "反馈信号送入温控模块", importance: "KEY", isInnovation: false };
  const repairId = evidenceBlocks([reference], 300)[1].id;
  await mockModels(async ({ calls }) => {
    const [result] = await analyze([reference], [...features, secondFeature]);
    assert.equal(result.category, "X");
    assert.equal(result.metrics.coverageRate, 100);
    assert.match(result.featureMappings[0].referenceDisclosure, /温度传感器采集温度/);
    assert.match(result.featureMappings[1].referenceDisclosure, /反馈信号送入温控模块/);
    assert.equal(calls.filter(prompt => prompt.includes("你是证据局部修复员")).length, 1);
  }, {
    extract: current => facts(current),
    repair: prompt => {
      const [context] = prompt.split("以下均为数据：目标")[1].split("\n待修复项目");
      assert.deepEqual(JSON.parse(context).featuresToCheck.map(feature => feature.id), ["F2"]);
      assert.ok(prompt.includes(repairId));
      return { documents: [{ id: "D1", disclosures: [{ featureId: "F2", disclosureStatus: "EXPLICIT", evidenceIds: [repairId] }] }] };
    },
  });
});

test("全文末尾保留，无静默截断或摘要替代", async () => {
  const full = "实施细节".repeat(5000) + "文末独有标志：反馈回路";
  const reference = { ...refs[0], description: full };
  await mockModels(async () => { assert.equal((await analyze([reference]))[0].category, "X"); }, {
    extract: (current, prompt) => {
      const blocks = JSON.parse(prompt.split("完整原文片段（未截断；编号中包含文献ID、claims/description/drawings来源和起点）：")[1]);
      assert.equal(blocks.filter(block => block.id.includes(":description:")).map(block => block.text).join(""), full);
      return facts(current);
    },
  });
});

test("组合未完成不能因B/C回复A而确认整批完成", async () => {
  await mockModels(async () => {
    const result = await analyze(refs.slice(0, 2));
    assert.ok(result.every(row => row.category === "REVIEW_REQUIRED" && row.riskFlags.includes("COMBINATION_ANALYSIS_INCOMPLETE")));
  }, { combinations: () => ({ analysisComplete: false, unresolvedIssues: ["缺少具体结合依据"], combinations: [] }),
    decide: ids => ({ relationships: ids.map(documentId => ({ documentId, relation: "A", judgmentPath: "A_BACKGROUND", combinationDocumentIds: [],
      xNoveltyEvaluated: true, xInventivenessEvaluated: true, yEvaluated: true, analysisScope: "本次输入", unresolvedKeyIssues: [],
      aRelevanceReason: "均有温控检测", reason: "均有温控检测", yCombinationAnalysis: { status: "NOT_SUPPORTED", reason: "无支持组合" } })) }),
  });
});

test("混合批次的X新颖性因Y未完成被误拒后，按本篇证据独立复核", async () => {
  const reviewGroups = [];
  await mockModels(async () => {
    const [novelty, background] = await analyze(refs.slice(0, 2));
    assert.equal(novelty.category, "X");
    assert.equal(novelty.subtype, "X_NOVELTY");
    assert.equal(novelty.ruleValidation.status, "PASS");
    assert.equal(novelty.decisionAudit.verifiedByThreeAgents, true);
    assert.equal(background.category, "REVIEW_REQUIRED");
    assert.ok(background.riskFlags.includes("COMBINATION_ANALYSIS_INCOMPLETE"));
    assert.deepEqual(reviewGroups, [["D1", "D2"], ["D1"], ["D2"]]);
  }, {
    combinations: () => ({ analysisComplete: false, unresolvedIssues: ["组合依据有待核查"], combinations: [] }),
    decide: (ids, prompt) => {
      assert.match(prompt, /单篇创造性和Y组合分析均非该路径的前置条件/);
      return { relationships: ids.map(documentId => documentId === "D1"
        ? { documentId, relation: "X", judgmentPath: "X_NOVELTY", reason: "单篇同一方案已公开全部必要特征",
          xNoveltyEvaluated: true, xInventivenessEvaluated: false, yEvaluated: false,
          yCombinationAnalysis: { status: "NOT_EVALUATED", reason: "本篇采用X新颖性路径" } }
        : { documentId, relation: "A", judgmentPath: "A_BACKGROUND", reason: "同为温控检测",
          aRelevanceReason: "同为温控检测", xNoveltyEvaluated: true, xInventivenessEvaluated: true,
          yEvaluated: false, analysisScope: "当前文献", yCombinationAnalysis: { status: "UNRESOLVED", reason: "组合依据有待核查" } }) };
    },
    verify: (ids, prompt) => {
      reviewGroups.push(ids);
      assert.match(prompt, /不得仅因yEvaluated或xInventivenessEvaluated为false/);
      const proposals = JSON.parse(prompt.split("智能体 B 的关系判断：")[1].split("\n")[0]);
      const verifyX = proposals.find(row => row.documentId === "D1");
      const verifyA = proposals.find(row => row.documentId === "D2");
      if (verifyX) {
        assert.equal(verifyX.yEvaluated, undefined);
        assert.equal(verifyX.xInventivenessEvaluated, undefined);
        assert.equal(verifyX.yCombinationAnalysis, undefined);
      }
      if (verifyA) assert.equal(verifyA.yEvaluated, false);
      assert.equal(prompt.includes('"combinationAnalysisComplete":false'), Boolean(verifyA));
      return { verdicts: ids.map(documentId => reviewGroups.length === 1
        ? { documentId, answer: "no", reason: "Y组合尚未分析完毕" }
        : { documentId, answer: documentId === "D1" ? "yes" : "no", reason: "按本候选类别证据复核" }) };
    },
  });
});

test("X新颖性仍须满足同一完整方案的程序条件", async () => {
  await mockModels(async () => {
    const [result] = await analyze([refs[0]]);
    assert.equal(result.category, "REVIEW_REQUIRED");
    assert.equal(result.candidateCategory, "X");
    assert.match(result.ruleValidation.errors.join(" "), /同一完整方案/);
  }, { extract: (reference) => {
    const value = facts(reference);
    value.documents[0].sameCoherentSolution = false;
    return value;
  } });
});

test("取消后保留已校验篇，恢复时不重复提取已完成文献", async () => {
  const originalCwd = process.cwd(), directory = fs.mkdtempSync(path.join(os.tmpdir(), "report-resume-"));
  const old = process.env.REPORT_EVIDENCE_CONCURRENCY; process.env.REPORT_EVIDENCE_CONCURRENCY = "1";
  process.chdir(directory);
  try { await mockModels(async ({ evidenceCalls }) => {
    await assert.rejects(runCancellableOperation("resume-test", "first", () => withPreparationCheckpointScope("same-owner", () =>
      withClassificationProgress(async event => { if (event.phase === "evidence" && event.completed === 1) await cancelOperation("resume-test", "first"); }, () => analyze()))), /已取消/);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(evidenceCalls, ["D1"]);
    const result = await withPreparationCheckpointScope("same-owner", () => analyze());
    assert.ok(result.every(row => row.category === "X"));
    assert.deepEqual(evidenceCalls, ["D1", "D2", "D3"]);
  }); }
  finally { process.chdir(originalCwd); if (old === undefined) delete process.env.REPORT_EVIDENCE_CONCURRENCY; else process.env.REPORT_EVIDENCE_CONCURRENCY = old; fs.rmSync(directory, { recursive: true, force: true }); }
});

test("多个报告共享模型容量，排队任务取消后不会再执行", async () => {
  const old = process.env.REPORT_MODEL_CONCURRENCY; process.env.REPORT_MODEL_CONCURRENCY = "1";
  let release, entered = false;
  const held = withClassificationModelSlot(() => new Promise(resolve => { release = resolve; }));
  const pending = runCancellableOperation("capacity-test", "queued", () => withClassificationModelSlot(async () => { entered = true; }));
  try { await cancelOperation("capacity-test", "queued"); await assert.rejects(pending, /已取消/); }
  finally { release(); await held; if (old === undefined) delete process.env.REPORT_MODEL_CONCURRENCY; else process.env.REPORT_MODEL_CONCURRENCY = old; }
  await new Promise(resolve => setImmediate(resolve)); assert.equal(entered, false);
  await withClassificationModelSlot(async () => {});
});
