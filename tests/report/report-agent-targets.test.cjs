require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { classifyAgentTargets } = require("../../src/modules/report/server/agent-target-classification.ts");
const { createReviewRequiredResult } = require("../../src/modules/report/server/services/document-relevance-classification/service.ts");
const { prepareBranchTargets } = require("../../src/modules/report/server/branch-targets.ts");
const { requiresStructuredClassificationReview } = require("../../src/modules/report/domain/structure-classification-policy.ts");

test("复核表保留可重新分类的排除文献，仅导出已纳入部分", () => {
  const { ClassificationTable } = require("../../src/modules/report/components/classification-table.tsx");
  const { renderToStaticMarkup } = require("react-dom/server");
  const items = ["EXCLUDE", "REVIEW_REQUIRED", "A"].map((category, index) => ({ patent: { id: `D${index}`, title: `文献${index}`, docNumber: String(index), source: "uploaded" }, classification: { category, ...(index === 1 ? { candidateCategory: "EXCLUDE" } : {}), featureMappings: [] } }));
  const edits = [];
  const tree = ClassificationTable({ items, disabled: true, onCategoryChange: (...args) => edits.push(args) });
  const markup = renderToStaticMarkup(tree);
  assert.match(markup, /文献0/);
  assert.match(markup, /文献1/);
  assert.match(markup, /文献2/);
  const evidence = renderToStaticMarkup(ClassificationTable({ evidenceOnly: true, onCategoryChange() {},
    items: [{ ...items[1], classification: { category: "REVIEW_REQUIRED", riskFlags: ["SCHEME_SCOPE_UNRESOLVED"], conclusion: "逐项比对已完成",
      featureMappings: [{ targetFeature: "控制器", assessment: "已披露", referenceDisclosure: "EXPLICIT：权利要求原文：控制器调节温度。" }] } }] }));
  assert.match(evidence, /查看逐项证据/);
  assert.match(evidence, /原文明确披露 权利要求原文：控制器调节温度/);
  assert.match(evidence, /逐项比对已完成/);
  assert.doesNotMatch(evidence, /combobox|分析未完成/);
  const visit = node => {
    if (!node || typeof node !== "object") return;
    if (node.props?.onValueChange) node.props.onValueChange("X");
    [node.props?.children].flat(Infinity).forEach(visit);
  };
  visit(tree);
  assert.deepEqual(edits, [[0, "X"], [1, "X"], [2, "X"]]);
  const empty = renderToStaticMarkup(ClassificationTable({ items: items.slice(0, 2), onCategoryChange() {} }));
  assert.match(empty, /文献0/);
  assert.match(empty, /文献1/);
  const { buildReportData } = require("../../src/modules/report/domain/report-data.ts");
  const report = buildReportData({ disclosure: { inventionName: "测试" }, classifications: items });
  assert.deepEqual(report.searchResults.map(item => item.id), ["D2"]);
  items[1].classification.category = "A";
  const restored = buildReportData({ disclosure: { inventionName: "测试" }, classifications: items });
  assert.deepEqual(restored.searchResults.map(item => item.id), ["D1", "D2"]);
});

test("逐方案结果为空时显示待复核候选，有方案结果时不重复显示汇总表", () => {
  const ts = require("typescript"), vm = require("node:vm");
  const source = ts.createSourceFile("workspace.tsx", fs.readFileSync("src/modules/report/components/report-workspace.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let condition, targetRows, hasResults;
  const visit = node => {
    if (ts.isJsxExpression(node) && node.expression?.getText(source).startsWith("classifications.length > 0 &&")) condition = node.expression.left.getText(source);
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "targetAnalysisRows") targetRows = node.initializer.getText(source);
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "hasTargetAnalysisResults") hasResults = node.initializer.getText(source);
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(condition);
  const visible = state => vm.runInNewContext(`const targetAnalysisRows = ${targetRows}; const hasTargetAnalysisResults = ${hasResults}; ${condition}`,
    { classifications: [{ patent: { id: "D1" } }], targetAnalyses: state.agentTargetClassifications?.outputs, analysis: { state },
      needsConfirmation: require("../../src/modules/report/domain/manual-target-categories.ts").needsSchemeConfirmation(state),
      hasManualScopes: state.agentTargetClassifications?.outputs.some(output => output.manualScope) });
  assert.equal(visible({}), true);
  assert.equal(visible({ agentTargetClassifications: { outputs: [{ targetId: "T1", results: [{ documentId: "D1", classification: { category: "X" } }] }], pendingParts: [] } }), false);
  assert.equal(visible({ agentTargetClassifications: { evidenceOnly: true, outputs: [{ targetId: "T1", results: [{ documentId: "D1", classification: { category: "X" } }] }], pendingParts: [] } }), true);
  assert.equal(visible({ agentTargetClassifications: { outputs: [], pendingParts: [{ reason: "方案归属待核对" }] } }), true);
  assert.equal(visible({ agentTargetClassifications: { outputs: [{ targetId: "T1", results: [] }], pendingParts: [] } }), true);
  assert.equal(visible({ classificationV2: { branchScopes: [] } }), false);
});

test("同源专利多项权利要求先核实引用链，明确共存时继续分析", async () => {
  const structure = { features: [{ id: "F1", text: "控制器" }, { id: "F2", text: "另一实施例的调节器" }],
    schemeGroups: [], alternatives: [], sourceBlocks: [{ id: "S1", text: "权利要求1：控制器。\n权利要求2：另一实施例的调节器。" }],
    memberships: [], relations: [], targets: [] };
  assert.equal(requiresStructuredClassificationReview({ targetStructure: structure, structureReviewRequired: true }), true);
  const result = await prepareBranchTargets(structure, async (prompt) => {
    assert.match(prompt, /不同权利要求编号或不同段落本身不代表不兼容/);
    return { items: [{ id: "CLAIM-SCOPE", status: "COEXIST", reason: "原文支持共同实施", sourceId: "S1", quote: structure.sourceBlocks[0].text, options: [] }] };
  });
  assert.equal(result.structure.targets.length, 1);
  assert.deepEqual(result.structure.targets[0].featureIds, ["F1", "F2"]);
  assert.deepEqual(result.pendingParts, []);
  const unresolved = await prepareBranchTargets(structure, async () => ({ items: [{ id: "CLAIM-SCOPE", status: "UNCERTAIN", reason: "引用链缺失", options: [] }] }));
  assert.deepEqual(unresolved.structure.targets, []);
  assert.equal(unresolved.pendingParts[0].id, "CLAIM-SCOPE");
});

test("技术特征阶段核对并保存替代方案，生成关键词时复用，改动特征后重新核对", async () => {
  const { prepareFeatureExtractionPlan, generateFeatureSearchPlan, confirmFeatureSearchPlan } = require("../../src/modules/report/server/feature-search-plan.ts");
  const { readPreparedSchemeReview } = require("../../src/modules/report/server/branch-targets.ts");
  const texts = ["充电控制器根据温度调节充电电流。", "储能模块采用电容器件或者高速锂电池。"];
  const disclosure = { inventionName: "充电控制", technicalSolution: texts.join("\n"), protectionPoints: "",
    sourceBlocks: texts.map((text, index) => ({ id: `S${index + 1}`, text, locator: `段落${index + 1}` })), ipcSuggestions: [] };
  const stages = [];
  const generate = async (prompt, schema) => {
    if (prompt.startsWith("第一阶段：")) {
      stages.push("units");
      return schema.parse({ units: texts.map((text, index) => ({ text, references: [`E${index + 1}`] })) });
    }
    if (prompt.startsWith("第二阶段：")) {
      stages.push("features");
      return schema.parse({ features: texts.map((text, index) => ({ text, unitIds: [`U${index + 1}`] })) });
    }
    if (prompt.startsWith("核实技术方案")) {
      stages.push("schemes");
      return schema.parse({ items: [{ id: "LOCAL-F2", status: "ALTERNATIVES", reason: "原文给出两个可选器件",
        sourceId: "S2", quote: texts[1], localChoice: { replaceText: "电容器件或者高速锂电池", terms: ["电容器件", "高速锂电池"] } }] });
    }
    stages.push("keywords");
    const [{ id }] = JSON.parse(prompt.split("数据：").at(-1));
    return schema.parse({ features: [{ id, keywords: id === "F1" ? ["充电控制器"] : ["电容器件", "高速锂电池"] }] });
  };
  const featurePlan = await prepareFeatureExtractionPlan(disclosure, generate);
  assert.deepEqual(stages, ["units", "features", "schemes"]);
  assert.deepEqual(featurePlan.features.map(feature => feature.text), texts);
  const restored = JSON.parse(JSON.stringify(featurePlan));
  const saved = readPreparedSchemeReview(restored);
  assert.deepEqual(saved.structure.targets.map(target => target.featureIds), [["F1", "LOCAL-F2-1"], ["F1", "LOCAL-F2-2"]]);
  assert.deepEqual(saved.structure.features.slice(-2).map(feature => feature.text), ["储能模块采用电容器件。", "储能模块采用高速锂电池。"]);
  const queryPlan = await generateFeatureSearchPlan(disclosure, restored, generate, async () => new Map());
  assert.deepEqual(stages.slice(3), ["keywords", "keywords"]);
  assert.deepEqual(readPreparedSchemeReview(confirmFeatureSearchPlan(queryPlan, disclosure)), saved);
  const edit = "蓄电模块采用电容器件或者高速锂电池。";
  restored.features[1].text = edit;
  restored.targetStructure.features[1].text = edit;
  assert.equal(readPreparedSchemeReview(restored), undefined);
  const refreshed = await generateFeatureSearchPlan(disclosure, restored, generate, async () => new Map());
  assert.deepEqual(stages.slice(5), ["schemes", "keywords", "keywords"]);
  assert.match(readPreparedSchemeReview(refreshed).structure.features.at(-1).text, /^蓄电模块/);
});

test("互斥方案分别调用同一智能体核对，不混合局部材料及关系", async () => {
  const structure = { features: [{ id: "C", text: "共同控制系统" }, { id: "A", text: "氧化物包覆层" }, { id: "B", text: "磷酸盐包覆层" }],
    relations: [{ id: "RA", fromId: "C", toId: "A" }, { id: "RB", fromId: "C", toId: "B" }],
    targets: [{ id: "T1", featureIds: ["C", "A"], relationIds: ["RA"] }, { id: "T2", featureIds: ["C", "B"], relationIds: ["RB"] }] };
  const calls = [];
  const result = await classifyAgentTargets(structure, [{ id: "D1" }], [{ targetId: "T1", label: "氧化物方案", partial: true }], async (...args) => {
    calls.push(args);
    return [{ ...createReviewRequiredResult(), category: "A" }];
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][4].map(f => f.id), ["C", "A"]);
  assert.deepEqual(calls[1][4].map(f => f.id), ["C", "B"]);
  assert.doesNotMatch(calls[0][0], /磷酸盐/);
  assert.doesNotMatch(calls[1][0], /氧化物/);
  assert.deepEqual(calls[0][6].map(r => r.id), ["RA"]);
  assert.equal(result[0].results[0].classification.category, "A");
  assert.equal(result[0].partial, true);
});

test("某方案失败保留其他方案成果，不能回退V2", async () => {
  let count = 0;
  const result = await classifyAgentTargets({ features: [{ id: "F1", text: "明确的控制方案" }], relations: [], targets: [{ id: "T1", featureIds: ["F1"], relationIds: [] }, { id: "T2", featureIds: ["F1"], relationIds: [] }] }, [{ id: "D1" }], [], async () => {
    if (++count === 1) throw new Error("模型失败");
    return [{ ...createReviewRequiredResult(), category: "X" }];
  });
  assert.equal(result[0].results[0].classification.category, "REVIEW_REQUIRED");
  assert.equal(result[1].results[0].classification.category, "X");
  assert.doesNotMatch(fs.readFileSync("src/modules/report/server/workflows/report-workflow.ts", "utf8"), /classifyTargetsV2/);
});
