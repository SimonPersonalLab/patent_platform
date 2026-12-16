import { z } from "zod";
import { identifyTechnicalUnits } from "./technical-units";
import { technicalSummaryIssues } from "./summary-policy";
import { featureEnvelope, primaryFeatureEnvelope, featureOutputFailureReason } from "./feature-envelope";
import { recordProcessError, recordProcessSnapshot, traceStage } from "@/infrastructure/observability/process-trace";
import { CLAIM_REFERENCE_BOUNDARY, FEATURE_EXTRACTION_POLICY_VERSION, FEATURE_MERGE_RULE, FEATURE_SCOPE_RULE, FEATURE_SUMMARY_FORMAT, hierarchyPrompt } from "./extraction-policy";
import { extractionFingerprint, orderFeatureExtraction } from "./extraction-stability";
import { applyFeatureRepair, primaryFeatureRepairEnvelope } from "./feature-repair";
import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { featureSearchJson } from "../../feature-search-model";
import { featureKinds, importanceCandidate, technicalDetails, auxiliaryParametersSchema, levelSchema, logicSchema, referencesSchema, featureOutput } from "./feature-output";
import { featureRelationTypeSchema } from "@/shared/contracts/target-structure";
import { createEvidenceResolver, evidenceCatalog, hydrateFeatureEvidence } from "./compact-evidence";
import { preparationCheckpoint } from "@/infrastructure/ai/preparation-checkpoint";
import type { FeaturePreparationStage } from "@/modules/patent-search/server/preparation-budget";
import { targetStructureSchema } from "../../../contracts/target-structure";

const finalExtractionSchema = z.object({
  features: z.array(z.object({ id: z.string(), text: z.string(), importance: z.literal("KEY"), isInnovation: z.boolean(), synonyms: z.array(z.string()) })).min(1),
  targetStructure: targetStructureSchema,
  structureReviewRequired: z.boolean(), warnings: z.array(z.string()), structureWarning: z.string(),
  qualityReviewCompleted: z.boolean(),
});

// 先接收独立条目，再逐项校验；可选元数据不应使有效特征整批丢失。
function normalizeFeatureOutput(value: z.output<typeof featureEnvelope>) {
  const warnings: string[] = [];
  const parsedFeatures: Array<z.infer<typeof featureOutput>["features"][number]> = [];
  const indexMap = new Map<number, number>();
  const rawParents = new Map<number, unknown>();
  value.features.forEach((raw, index) => {
    const entry = z.object({ text: z.string().trim().min(2).max(2000) }).safeParse(raw);
    if (!entry.success) { warnings.push(`第${index + 1}项特征缺少有效描述，未纳入结果，请对照原文补充。`); return; }
    const record = raw as Record<string, unknown>;
    const references: Array<{ sourceId: string; quote: string }> = [];
    if (record.references !== undefined) {
      if (!Array.isArray(record.references)) warnings.push(`第${index + 1}项来源格式不完整，需手动核对。`);
      else for (const item of record.references) {
        const parsed = z.object({ sourceId: z.string().min(1), quote: z.string().trim().min(1).max(4000) }).safeParse(item);
        if (parsed.success) references.push(parsed.data);
        else warnings.push(`第${index + 1}项部分来源格式无效，需手动核对。`);
      }
    }
    const type = z.enum(["CORE", "ADDITIONAL", "ALTERNATIVE", "DETAIL"]).safeParse(record.type);
    if (record.type != null && !type.success) warnings.push(`第${index + 1}项特征类型无法识别，已保留待确认。`);
    const groups = z.array(z.string().min(1)).safeParse(record.groups);
    if (record.groups != null && !groups.success) warnings.push(`第${index + 1}项构思归属格式无效，已保留待确认。`);
    const kinds = featureKinds.safeParse(record.featureKinds);
    const importance = importanceCandidate.safeParse(record.importanceCandidate);
    const details = technicalDetails.safeParse(record.technicalDetails);
    const level = levelSchema.safeParse(record.featureLevel);
    const unitIds = z.array(z.string().min(1)).safeParse(record.unitIds);
    const hierarchy = z.enum(["L1", "L2", "UNKNOWN"]).safeParse(record.hierarchyLevel);
    const parameters = auxiliaryParametersSchema.safeParse(record.parameters);
    const uncertainties = z.array(z.string().trim().min(1).max(500)).max(10).safeParse(record.uncertainties);
    if (record.featureKinds != null && !kinds.success) warnings.push(`第${index + 1}项工程类型无法识别，需人工核对。`);
    if (record.importanceCandidate != null && !importance.success) warnings.push(`第${index + 1}项重要性无法识别，需人工核对。`);
    if (record.technicalDetails != null && !details.success) warnings.push(`第${index + 1}项技术要素格式无效，需人工核对。`);
    if (record.featureLevel != null && !level.success) warnings.push(`第${index + 1}项特征层级格式无效，需人工核对。`);
    if (record.uncertainties != null && !uncertainties.success) warnings.push(`第${index + 1}项疑点格式无效，需人工核对。`);
    indexMap.set(index + 1, parsedFeatures.length + 1);
    if (record.parentIndex != null && (!hierarchy.success || hierarchy.data !== "L1")) rawParents.set(parsedFeatures.length + 1, record.parentIndex);
    parsedFeatures.push({ text: entry.data.text, ...(typeof record.originalText === "string" ? { originalText: record.originalText } : {}), references, unitIds: unitIds.success ? [...new Set(unitIds.data)] : [], hierarchyLevel: hierarchy.success ? hierarchy.data : "UNKNOWN", ...(type.success ? { type: type.data } : {}), ...(groups.success ? { groups: groups.data } : {}), ...(kinds.success ? { featureKinds: [...new Set(kinds.data)] } : {}), ...(importance.success ? { importanceCandidate: importance.data } : {}), ...(details.success ? { technicalDetails: details.data } : {}), ...(level.success ? { featureLevel: level.data } : {}), ...(parameters.success ? { parameters: parameters.data } : {}), ...(uncertainties.success ? { uncertainties: uncertainties.data } : {}) });
  });
  const groupSchema = z.object({ id: z.string().min(1), description: z.string().min(1) });
  const groups = Array.isArray(value.groups) ? value.groups.flatMap(item => { const result = groupSchema.safeParse(item); if (!result.success) { warnings.push("部分构思信息格式无效，需人工补充。"); return []; } return [result.data]; }) : [];
  if (value.groups != null && !Array.isArray(value.groups)) warnings.push("构思信息格式无效，需人工补充。");
  const indexOf = (item: unknown) => typeof item === "number" && Number.isInteger(item) ? indexMap.get(item) : typeof item === "string" && /^(?:F)?[1-9]\d*$/i.test(item) ? indexMap.get(Number(item.replace(/^F/i, ""))) : undefined;
  for (const [child, rawParent] of rawParents) {
    const parent = indexOf(rawParent);
    if (!parent || parent === child) { warnings.push("部分父子层级引用无效，需人工核对。"); continue; }
    parsedFeatures[child - 1].parentIndex = parent;
  }
  for (const [index, feature] of parsedFeatures.entries()) {
    const visited = new Set([index + 1]);
    let parent = feature.parentIndex;
    while (parent) {
      if (visited.has(parent)) { delete feature.parentIndex; warnings.push("父子层级存在循环，已移除错误引用，请人工核对。"); break; }
      visited.add(parent); parent = parsedFeatures[parent - 1]?.parentIndex;
    }
  }
  const relations = Array.isArray(value.relations) ? value.relations.flatMap(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { warnings.push("部分技术关系格式无效，需人工补充。"); return []; }
    const item = raw as Record<string, unknown>, from = indexOf(item.from), to = indexOf(item.to), type = featureRelationTypeSchema.safeParse(item.type), description = z.string().trim().min(1).max(500).safeParse(item.description);
    if (!from || !to || from === to || (!type.success && !description.success)) { warnings.push("部分技术关系引用或描述无效，需人工补充。"); return []; }
    const optional = z.object({ logic: logicSchema.optional(), references: referencesSchema.optional(), uncertainty: z.string().max(500).optional() }).safeParse(item);
    if (!optional.success) warnings.push("部分关系说明或原文依据格式无效，需人工核对。");
    return [{ from, to, ...(type.success ? { type: type.data } : {}), ...(description.success ? { description: description.data } : {}), ...(optional.success ? optional.data : {}) }];
  }) : [];
  if (value.relations != null && !Array.isArray(value.relations)) warnings.push("技术关系格式无效，需人工补充。");
  const alternatives = Array.isArray(value.alternatives) ? value.alternatives.flatMap(raw => {
    if (!Array.isArray(raw)) { warnings.push("部分替代分支格式无效，需人工补充。"); return []; }
    const ids = raw.map(indexOf);
    if (ids.length < 2 || ids.some(id => !id) || new Set(ids).size !== ids.length) { warnings.push("部分替代分支引用无效，需人工补充。"); return []; }
    return [ids as number[]];
  }) : [];
  if (value.alternatives != null && !Array.isArray(value.alternatives)) warnings.push("替代分支格式无效，需人工补充。");
  return { extracted: featureOutput.parse({ features: parsedFeatures, groups, relations, alternatives }), warnings: [...new Set(warnings)].slice(0, 18) };
}

function hierarchyIssues(features: z.infer<typeof featureOutput>["features"], unitIds: string[], blocks: Array<{ id: string; text: string }>) {
  const issues: string[] = [];
  const summaryIssues: string[] = [];
  const overDetailedIndices: number[] = [];
  const invalidIndices = new Set<number>();
  const issueFor = (index: number, text: string) => { invalidIndices.add(index + 1); issues.push(text); };
  const covered = new Set<string>();
  for (const [index, feature] of features.entries()) {
    // 表达质量单独提示，不因概括方式不同重建已经有效的技术边界。
    for (const issue of technicalSummaryIssues(feature.text, feature.hierarchyLevel)) {
      if (issue.includes("描述过于宽泛")) issueFor(index, `第${index + 1}项：${issue}。`);
      else {
        summaryIssues.push(`第${index + 1}项：${issue}。`);
        if (issue.includes("逐项复述")) overDetailedIndices.push(index + 1);
      }
    }
    if (unitIds.length && feature.hierarchyLevel === "L1" && (!feature.unitIds?.length || feature.unitIds.some(id => !unitIds.includes(id))))
      issueFor(index, `第${index + 1}项一级特征的单元映射缺失或无效。`);
    if (feature.hierarchyLevel === "L1") {
      const grounded = feature.references?.some(ref => blocks.some(block => block.id === ref.sourceId && normalize(block.text).includes(normalize(ref.quote))))
        || blocks.some(block => normalize(block.text).includes(normalize(feature.text)));
      if (grounded) feature.unitIds?.filter(id => unitIds.includes(id)).forEach(id => covered.add(id));
      else issueFor(index, `第${index + 1}项一级特征缺少可回查原文依据。`);
    }
  }
  const missing = unitIds.filter(id => !covered.has(id));
  if (missing.length) issues.push(`以下独立技术单元未落实到有依据的一级特征：${missing.join("、")}。`);
  return { issues, summaryIssues, overDetailedIndices, missing, invalidIndices: [...invalidIndices] };
}
const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "").replace(/[‐‑–—−]/g, "-");

const qualityReviewSchema = primaryFeatureRepairEnvelope.extend({
  excludedFeatureIndices: z.array(z.number().int().positive()).default([]),
  contextUnits: z.array(z.object({ unitId: z.string(), reason: z.string().trim().min(1).max(500) })).default([]),
  newUnits: z.array(z.object({ text: z.string().trim().min(2).max(2000), references: referencesSchema.min(1) })).default([]),
  issues: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});

/** 只提取并核验技术特征及结构，不生成关键词、IPC 或检索式。 */
export async function extractDisclosureFeatures(disclosure: ParsedDisclosure, generate = featureSearchJson, reviewer = generate === featureSearchJson ? featureSearchJson : undefined) {
  if (generate !== featureSearchJson || reviewer !== featureSearchJson) return extractDisclosureFeaturesUncached(disclosure, generate, reviewer);
  // 保存最终边界及待核对信息，避免复用初始分层后再次修复而产生新版本。
  // 只纳入实际参与提取的输入；用户编辑后的检索计划不经过此处。
  const plainParagraphs = disclosure.parseMode === "text" && disclosure.sourceBlocks?.every(block =>
    block.id.startsWith("DISC-") && !block.tableContext && !block.page && (!block.origin || block.origin === "native_text"));
  const input = {
    inventionName: disclosure.inventionName, technicalField: disclosure.technicalField,
    technicalProblem: disclosure.technicalProblem, beneficialEffects: disclosure.beneficialEffects,
    sourceLimitations: disclosure.sourceLimitations, technicalSolution: disclosure.technicalSolution,
    protectionPoints: disclosure.protectionPoints,
    sourceBlocks: plainParagraphs ? disclosure.sourceBlocks?.map(({ id, text }) => ({ id, text })) : disclosure.sourceBlocks,
  };
  const result = await preparationCheckpoint("features-final", [FEATURE_EXTRACTION_POLICY_VERSION, extractionFingerprint(input)],
    value => finalExtractionSchema.parse(value), async () => finalExtractionSchema.parse(await extractDisclosureFeaturesUncached(disclosure, generate, reviewer)), {
      firstResultWins: true, reusable: value => value.qualityReviewCompleted,
    });
  // 共享同文提取结果，定位必须来自本次输入，不能把 Word 段落位置带给粘贴的文字或反过来。
  if (plainParagraphs && result.targetStructure.sourceBlocks) {
    const locators = new Map(disclosure.sourceBlocks?.map(block => [block.id, block.locator]));
    for (const block of result.targetStructure.sourceBlocks) block.locator = locators.get(block.id) ?? block.locator;
  }
  return result;
}

async function extractDisclosureFeaturesUncached(disclosure: ParsedDisclosure, generate: typeof featureSearchJson, reviewer?: typeof featureSearchJson) {
  const source = [disclosure.technicalSolution, disclosure.protectionPoints].filter(Boolean).join("\n");
  if (!source.trim()) throw new Error("交底书缺少技术方案及技术保护点，无法提取技术特征。");
  const rawBlocks = disclosure.sourceBlocks || [];
  const sections = [{ id: "PARSED-SOLUTION", text: disclosure.technicalSolution, locator: "已解析技术方案（非原文位置）" }, { id: "PARSED-PROTECTION", text: disclosure.protectionPoints || "", locator: "已解析保护点（非原文位置）" }].filter(item => item.text.trim());
  const allBlocks = [...rawBlocks, ...sections];
  // 来源文本已包含完整材料；仅补充尚未出现在来源中的解析章节，减少重复输入。
  const readable = normalize(rawBlocks.map(block => block.text).join("\n"));
  const modelBlocks = rawBlocks.length ? [...rawBlocks, ...sections.filter(section => !readable.includes(normalize(section.text)))] : sections;
  const context = { inventionName: disclosure.inventionName, technicalField: disclosure.technicalField, technicalProblem: disclosure.technicalProblem, beneficialEffects: disclosure.beneficialEffects, sourceLimitations: disclosure.sourceLimitations,
    // 结构坐标仅用于理解单元格归属，引用仍须逐字来自对应 sourceBlock.text。
    tableCoordinates: rawBlocks.filter(block => block.tableContext).map(block => ({ sourceId: block.id, ...block.tableContext })),
  };
  recordProcessSnapshot("report.features.input", { inputHash: extractionFingerprint({ context, blocks: modelBlocks }), policyVersion: FEATURE_EXTRACTION_POLICY_VERSION, itemCount: modelBlocks.length });
  const catalog = evidenceCatalog(modelBlocks);
  const resolve = createEvidenceResolver(catalog);
  const invokeStage = <T,>(stage: FeaturePreparationStage, prompt: string, schema: z.ZodType<T>): Promise<T> => {
    const action = () => generate === featureSearchJson ? featureSearchJson(prompt, schema, stage) : generate(prompt, schema);
    if (generate !== featureSearchJson || stage === "repair") return action();
    return preparationCheckpoint(stage, [FEATURE_EXTRACTION_POLICY_VERSION, extractionFingerprint(prompt)], value => schema.parse(value), action,
      { reusable: value => {
        const data = value as { features?: Array<{ text: string }>; units?: Array<{ references: unknown[] }> };
        return stage === "hierarchy" ? !!data.features?.some(item => item.text.trim().length >= 2)
          : !!data.units?.every(unit => {
            const refs = resolve(unit.references);
            return refs.length > 0 && refs.length === unit.references.length && refs.every(ref => allBlocks.some(block => block.id === ref.sourceId && normalize(block.text).includes(normalize(ref.quote))));
          });
      } });
  };
  const inventory = await traceStage("report.identify_technical_units", () => identifyTechnicalUnits(source, modelBlocks.map(({ id, text }) => ({ id, text })), context,
    (prompt, schema) => invokeStage("units", prompt, schema)));
  const prompt = hierarchyPrompt(context, catalog, inventory.units.map(({ references, ...unit }) => ({ ...unit, sourceIds: [...new Set(references.map(ref => ref.sourceId))] })));
  const hydrate = <T,>(value: T) => hydrateFeatureEvidence(value, inventory.units, catalog);
  let normalized: ReturnType<typeof normalizeFeatureOutput>;
  try {
    normalized = normalizeFeatureOutput(featureEnvelope.parse(hydrate(primaryFeatureEnvelope.parse(await traceStage("report.build_feature_hierarchy", () => invokeStage("hierarchy", prompt, primaryFeatureEnvelope))))));
  } catch (error) {
    assertOperationActive();
    const structured = error as { detail?: string; name?: string };
    if (!(error instanceof z.ZodError) && !(structured?.name === "StructuredOutputError" && ["invalid_schema", "invalid_json", "empty_answer", "truncated_answer"].includes(structured.detail || ""))) throw error;
    recordProcessError("report.features.build_structure", error);
    try {
      normalized = normalizeFeatureOutput(featureEnvelope.parse(hydrate(primaryFeatureEnvelope.parse(await invokeStage("hierarchy", `${prompt}\n上次返回结构不可用：${featureOutputFailureReason(error)}。请修正对应结构，只返回完整合法JSON对象。features为非空数组，每项必须包含非空text字符串、hierarchyLevel:L1及unitIds。不得输出二级特征或父级字段。无法确定的references、groups、relations和alternatives可留空，不能编造。`, primaryFeatureEnvelope)))));
      normalized.warnings.push("特征提取首次返回格式异常，已重新生成，请核对结果。");
    } catch (retryError) {
      assertOperationActive();
      const retry = retryError as { name?: string; detail?: string };
      recordProcessError("report.features.build_structure_retry", retryError);
      if (retryError instanceof z.ZodError || (retry?.name === "StructuredOutputError" && ["invalid_schema", "invalid_json", "empty_answer", "truncated_answer"].includes(retry.detail || "")))
        throw new Error(`技术特征提取连续两次返回无效结构：${featureOutputFailureReason(retryError)}。请重试或检查模型输出配置。`, { cause: retryError });
      throw retryError;
    }
  }
  const unitIds = inventory.units.map(unit => unit.id);
  normalized.extracted = orderFeatureExtraction(normalized.extracted, inventory.units, allBlocks);
  recordProcessSnapshot("report.feature_hierarchy.initial", { outputHash: extractionFingerprint(normalized.extracted), policyVersion: FEATURE_EXTRACTION_POLICY_VERSION, itemCount: normalized.extracted.features.length });
  let review = hierarchyIssues(normalized.extracted.features, unitIds, allBlocks);
  if (review.issues.length) {
    try {
      const allowedUnits = [...new Set([...review.missing, ...review.invalidIndices.flatMap(index => normalized.extracted.features[index - 1].unitIds || [])])].filter(id => unitIds.includes(id));
      const affected = new Set(review.invalidIndices);
      for (const index of review.invalidIndices) {
        const parent = normalized.extracted.features[index - 1]?.parentIndex;
        if (parent) affected.add(parent);
      }
      const relatedUnits = inventory.units.filter(unit => allowedUnits.includes(unit.id));
      const sourceIds = new Set(relatedUnits.flatMap(unit => unit.references.map(ref => ref.sourceId)));
      for (const index of affected) normalized.extracted.features[index - 1]?.references?.forEach(ref => sourceIds.add(ref.sourceId));
      const repairPrompt = `【局部修复：本段输出约定取代前文完整JSON约定】
只修复一级特征及单元关联，不生成二级或父子层级。同一任务可关联多个不同机制，不改变技术单元边界，不得改写技术限定或编造内容。
${FEATURE_SUMMARY_FORMAT}
${CLAIM_REFERENCE_BOUNDARY}
相关原文：${JSON.stringify(modelBlocks.filter(block => sourceIds.has(block.id)))}
相关单元：${JSON.stringify(relatedUnits)}
冻结一级任务索引（用于核对任务边界，不能重写）：${JSON.stringify(normalized.extracted.features.flatMap((item, index) => item.hierarchyLevel === "L1" ? [{ featureIndex: index + 1, text: item.text, unitIds: item.unitIds }] : []))}
检查问题：${JSON.stringify(review.issues)}
只允许更新或删除以下原始特征序号：${JSON.stringify(review.invalidIndices)}；其余条目已冻结，不能改写或重建。只允许新增或修复以下单元：${JSON.stringify(allowedUnits)}。
当前结果（仅相关条目，原始序号不变）：${JSON.stringify([...affected].map(index => ({ featureIndex: index, feature: normalized.extracted.features[index - 1] })))}
只输出补丁JSON：{"updates":[{"featureIndex":原始序号,"feature":完整修复条目}],"additions":[新增完整条目],"removals":[原始序号],"addedRelations":[]}。无对应操作填空数组。
所有修复条目hierarchyLevel只能为L1。同一任务归并多个单元是有效关联，不因没有二级而拆分或补建子项。不得改变第一阶段单元边界，不得触碰已有效特征。
关系端点沿用当前结果原始序号；新增项依additions顺序暂编号为${normalized.extracted.features.length + 1}起，服务器删除后统一重映射。不要提前重编号。需要新增关系时仅关联修复或新增项，并提供原文引用。不得输出features字段或整份结果。`;
      const patch = primaryFeatureRepairEnvelope.parse(await traceStage("report.repair_feature_hierarchy", () => invokeStage("repair", repairPrompt, primaryFeatureRepairEnvelope)));
      const applied = applyFeatureRepair(normalized.extracted, patch, review.invalidIndices, allowedUnits);
      const repaired = normalizeFeatureOutput(featureEnvelope.parse(hydrate(applied.value)));
      const nextReview = hierarchyIssues(repaired.extracted.features, unitIds, allBlocks);
      // 修正不得以丢失更多技术单元换取更少的层级问题。
      if (nextReview.missing.every(id => review.missing.includes(id)) && nextReview.issues.length <= review.issues.length
        && (nextReview.issues.length < review.issues.length || nextReview.missing.length < review.missing.length)) {
        normalized = { extracted: repaired.extracted, warnings: [...normalized.warnings, ...repaired.warnings, ...applied.warnings] }; review = nextReview;
      } else normalized.warnings.push("局部修复未改善覆盖或层级，已保留原有结果。");
    } catch (error) { assertOperationActive(); recordProcessError("report.features.local_repair", error); normalized.warnings.push("局部分层修正未完成，已保留首次有效结果，请核对层级及单元覆盖。"); }
  }
  let excludedIndices = review.overDetailedIndices;
  let qualityReviewCompleted = false;
  if (reviewer) {
    try {
      const original = normalized.extracted;
      const prompt = `你是独立的技术特征质量核验智能体。逐项核查候选特征，并阅读未被候选覆盖的原文，检查漏提、重复、错误合并、过度拆分及纯引用误提。
${FEATURE_SUMMARY_FORMAT}
${FEATURE_MERGE_RULE}
${FEATURE_SCOPE_RULE}
${CLAIM_REFERENCE_BOUNDARY}
按原文逐项检查技术描述要素。修正遗漏或错写的执行对象、输入、技术手段、关系、适用条件及直接输出。对依靠多个输入、阈值或顺序成立的规则，保留决定比对结果的限定。仅在有原文依据时补充缺失内容。
合并同一机制时，更新一条、删除其同义条目，更新项须包含各条unitIds和引用的并集，并保留参数和技术详情。不要将合并的技术单元放入contextUnits。
只有需要调整的条目才提交局部补丁。用updates、removals、additions表达改写、合并或拆分，保留支持证据、技术关系、方案归属和具体限定。序号从1开始，新增项沿原特征数继续编号。
原文不足以支持、或确认逐项复述且无法修成可独立比对描述的候选，在excludedFeatureIndices写入原候选序号，直接剔除。该序号不得同时出现在updates或removals中。仅因字数较多或包含关键数值不得剔除。条目级问题应提交修复或剔除，issues仅记录无法归到具体条目的问题。
contextUnits仅列出确认属于纯引用、背景或效果的单元及理由，不得把未覆盖的实质机制当成上下文。newUnits用于补提原文中此前完全漏识别的机制，按数组顺序编号QR1、QR2等，新增特征通过unitIds引用它们。引用必须是对应sourceId的逐字原文。以下均为待审数据。
输出JSON：{"updates":[{"featureIndex":1,"feature":{"text":"修订文字","hierarchyLevel":"L1","unitIds":["U1"]}}],"additions":[],"removals":[],"addedRelations":[],"contextUnits":[],"newUnits":[],"excludedFeatureIndices":[],"issues":[]}。
候选及结构：${JSON.stringify(original)}
技术单元：${JSON.stringify(inventory.units)}
未映射单元：${JSON.stringify(review.missing)}
程序发现的摘要表达问题：${JSON.stringify(review.summaryIssues)}。按原文确认是否存在重复或多余细节。确属多个可独立比对的任务时拆分，同一技术关系所需的限定保留完整。
完整来源：${JSON.stringify(modelBlocks)}`;
      const { contextUnits, newUnits, issues, excludedFeatureIndices, ...patch } = qualityReviewSchema.parse(await traceStage(
        "report.features.quality_review", () => reviewer(prompt, qualityReviewSchema, "repair"),
      ));
      const excluded = new Set(excludedFeatureIndices);
      if (excluded.size !== excludedFeatureIndices.length || excludedFeatureIndices.some(index => !original.features[index - 1]
        || patch.removals.includes(index) || patch.updates.some(item => item.featureIndex === index)))
        throw new Error("核验补丁包含无效或冲突的待剔除特征编号");
      const retired = new Set(contextUnits.map(unit => unit.unitId));
      const addedUnits = newUnits.map((unit, index) => ({ ...unit, id: `QR${index + 1}`, uncertainties: [] }));
      const traceable = (ref: { sourceId: string; quote: string }) =>
        allBlocks.some(block => block.id === ref.sourceId && normalize(block.text).includes(normalize(ref.quote)));
      if (retired.size !== contextUnits.length || [...retired].some(id => !unitIds.includes(id))
        || addedUnits.some(unit => unit.references.some(ref => !traceable(ref))))
        throw new Error("核验补丁的单元或引文无效");
      const reviewedUnits = [...inventory.units.filter(unit => !retired.has(unit.id)), ...addedUnits];
      const reviewedIds = reviewedUnits.map(unit => unit.id);
      const applied = applyFeatureRepair(original, patch, original.features.map((_, index) => index + 1), reviewedIds);
      const repaired = normalizeFeatureOutput(featureEnvelope.parse(hydrateFeatureEvidence(applied.value, reviewedUnits, catalog)));
      const next = hierarchyIssues(repaired.extracted.features, reviewedIds, allBlocks);
      if (applied.warnings.length || repaired.warnings.length || next.issues.some(issue => !review.issues.includes(issue))
        || next.missing.some(id => !review.missing.includes(id))
        || repaired.extracted.features.some(feature => feature.unitIds?.some(id => retired.has(id))
          || feature.groups?.some(id => !original.groups?.some(group => group.id === id))
          || feature.references?.some(ref => !traceable(ref)))
        || repaired.extracted.relations?.some(relation => relation.references?.some(ref => !traceable(ref))))
        throw new Error("核验补丁会丢失覆盖或包含无效引用");
      for (const [index, feature] of original.features.entries()) {
        const updated = patch.updates.find(item => item.featureIndex === index + 1)?.feature;
        if (updated?.groups && JSON.stringify(updated.groups) !== JSON.stringify(feature.groups || []))
          throw new Error("核验补丁改变了方案归属");
        if (updated?.parameters?.length && feature.parameters?.some(parameter =>
          !updated.parameters?.some(item => JSON.stringify(item) === JSON.stringify(parameter))))
          throw new Error("核验补丁遗漏了原有参数限定");
        if (updated?.references?.length && feature.references?.some(ref =>
          !repaired.extracted.features.some(candidate => candidate.references?.some(item =>
            item.sourceId === ref.sourceId && normalize(item.quote) === normalize(ref.quote)))))
          throw new Error("核验补丁遗漏了原有证据");
        if (!patch.removals.includes(index + 1)) continue;
        const ids = feature.unitIds || [];
        const retained = repaired.extracted.features.find(candidate =>
          ids.length > 0 && ids.every(id => candidate.unitIds?.includes(id))
          && JSON.stringify([...(candidate.groups || [])].sort()) === JSON.stringify([...(feature.groups || [])].sort())
          && (feature.references || []).every(ref => candidate.references?.some(item => item.sourceId === ref.sourceId && normalize(item.quote) === normalize(ref.quote)))
          && (feature.parameters || []).every(parameter => candidate.parameters?.some(item => JSON.stringify(item) === JSON.stringify(parameter)))
          && Object.entries(feature.technicalDetails || {}).every(([key, value]) =>
            candidate.technicalDetails?.[key as keyof typeof candidate.technicalDetails] === value));
        if (retained) continue;
        if (feature.groups?.length || feature.parameters?.length || feature.technicalDetails && Object.keys(feature.technicalDetails).length)
          throw new Error("核验补丁删除了带方案归属或具体限定的特征");
        const preservedReferences = repaired.extracted.features.flatMap(candidate => candidate.references || []);
        if (!ids.every(id => retired.has(id)) && feature.references?.some(ref =>
          !preservedReferences.some(item => item.sourceId === ref.sourceId && normalize(item.quote) === normalize(ref.quote))))
          throw new Error("核验补丁遗漏了原有证据");
      }
      inventory.units = reviewedUnits;
      normalized.extracted = repaired.extracted;
      review = next;
      excludedIndices = excludedFeatureIndices.map(index => index - patch.removals.filter(removed => removed < index).length);
      normalized.warnings.push(...issues.map(issue => `技术特征待核对：${issue}`));
      qualityReviewCompleted = true;
    } catch (error) {
      assertOperationActive();
      recordProcessError("report.features.quality_review", error);
      excludedIndices = [...new Set([...review.overDetailedIndices, ...review.invalidIndices])];
    }
  }
  let extracted = normalized.extracted;
  if (excludedIndices.length) {
    if (excludedIndices.length === extracted.features.length)
      throw new Error("未提取到符合要求的技术特征，请重新提取。");
    const excluded = new Set(excludedIndices);
    const excludedUnitIds = new Set(extracted.features.flatMap((feature, index) => excluded.has(index + 1) ? feature.unitIds || [] : []));
    const filtered = applyFeatureRepair(extracted, { updates: [], additions: [], removals: excludedIndices, addedRelations: [] }, excludedIndices, []);
    extracted = featureOutput.parse(filtered.value);
    const retainedUnitIds = new Set(extracted.features.flatMap(feature => feature.unitIds || []));
    inventory.units = inventory.units.filter(unit => !excludedUnitIds.has(unit.id) || retainedUnitIds.has(unit.id));
    review = hierarchyIssues(extracted.features, inventory.units.map(unit => unit.id), allBlocks);
  }
  const extractionWarnings: string[] = [...inventory.warnings, ...normalized.warnings, ...review.issues];
  // 未覆盖单元留在technicalUnitReview中供核对，不能自动冒充一级或补建二级。
  extracted = orderFeatureExtraction(extracted, inventory.units, allBlocks);
  const texts = [...new Set(extracted.features.map(item => item.text))];
  const features = texts.map((text, index) => ({ id: `F${index + 1}`, text, importance: "KEY" as const, isInnovation: false, synonyms: [] }));
  // 保留提取文本段落；没有可回查段落时仅使用已解析章节并明确标记。
  const groups = extracted.groups || [];
  const featureRows = texts.map((text, index) => {
    const duplicates = extracted.features.filter(item => item.text === text);
    const original = duplicates[0];
    if (duplicates.length > 1 && duplicates.some(item => JSON.stringify({ type: item.type, featureKinds: item.featureKinds, importanceCandidate: item.importanceCandidate, technicalDetails: item.technicalDetails, parameters: item.parameters, featureLevel: item.featureLevel, parentIndex: item.parentIndex }) !== JSON.stringify({ type: original.type, featureKinds: original.featureKinds, importanceCandidate: original.importanceCandidate, technicalDetails: original.technicalDetails, parameters: original.parameters, featureLevel: original.featureLevel, parentIndex: original.parentIndex })))
      extractionWarnings.push(`F${index + 1}：重复描述的技术要素或层级不一致，已保留首项信息和原文来源，请人工核对。`);
    const references = [...new Map(duplicates.flatMap(item => item.references || []).map(ref => [`${ref.sourceId}\0${ref.quote}`, ref])).values()];
    const citations = references.filter(ref => allBlocks.some(block => block.id === ref.sourceId && normalize(block.text).includes(normalize(ref.quote))));
    if (!citations.length && !references.length) {
      const block = allBlocks.find(item => normalize(item.text).includes(normalize(text)));
      if (block) citations.push({ sourceId: block.id, quote: text });
    }
    const sourceIds = [...new Set(citations.map(ref => ref.sourceId))];
    const suggestedQuotes = references.filter(ref => !citations.includes(ref)).map(ref => ref.quote);
    const memberships = [...new Set(duplicates.flatMap(item => item.groups || []))];
    const unitIds = [...new Set(duplicates.flatMap(item => item.unitIds || []))];
    const parentText = original.parentIndex ? extracted.features[original.parentIndex - 1]?.text : undefined;
    const parentIndex = parentText ? texts.indexOf(parentText) : -1;
    const parentFeatureId = parentIndex >= 0 && parentIndex !== index ? `F${parentIndex + 1}` : undefined;
    return { id: `F${index + 1}`, text, originalText: original.originalText || text, type: original.type || "UNDETERMINED" as const, hierarchyLevel: original.hierarchyLevel || "UNKNOWN" as const, unitIds, featureKinds: original.featureKinds, importanceCandidate: original.importanceCandidate, technicalDetails: original.technicalDetails, featureLevel: original.featureLevel, parentFeatureId, parameters: original.parameters, uncertainties: original.uncertainties, sourceIds, citations, suggestedQuotes, sourceStatus: citations.length ? "LOCATED" as const : "UNLOCATED" as const, reviewStatus: "PENDING" as const, memberships };
  });
  for (const row of featureRows) {
    if (row.hierarchyLevel === "L1" && row.parentFeatureId) {
      row.parentFeatureId = undefined; row.hierarchyLevel = "UNKNOWN"; extractionWarnings.push(`${row.id}：特征层级或父级关系不明确，请人工核对。`);
    }
  }
  for (const row of featureRows) {
    if ((row.hierarchyLevel === "L2" && (!row.parentFeatureId || featureRows.find(item => item.id === row.parentFeatureId)?.hierarchyLevel !== "L1")) || (row.hierarchyLevel === "UNKNOWN" && row.parentFeatureId)) {
      row.parentFeatureId = undefined; row.hierarchyLevel = "UNKNOWN"; extractionWarnings.push(`${row.id}：特征层级或父级关系不明确，请人工核对。`);
    }
    const visited = new Set([row.id]);
    let parent = row.parentFeatureId;
    while (parent) {
      if (visited.has(parent)) { row.parentFeatureId = undefined; extractionWarnings.push("特征归并后父子层级存在循环，已移除错误引用。"); break; }
      visited.add(parent); parent = featureRows.find(item => item.id === parent)?.parentFeatureId;
    }
  }
  for (const row of featureRows) {
    if (row.hierarchyLevel === "L1" && row.sourceStatus !== "LOCATED" && !featureRows.some(child => child.hierarchyLevel === "L2" && child.parentFeatureId === row.id)) {
      row.hierarchyLevel = "UNKNOWN"; extractionWarnings.push(`${row.id}：一级特征缺少可回查原文依据，暂列为层级待核对。`);
    }
  }
  const technicalUnitReview = {
    units: inventory.units.map(unit => ({ ...unit, featureIds: featureRows.filter(row => row.unitIds.includes(unit.id) && row.hierarchyLevel === "L1" && row.sourceStatus === "LOCATED").map(row => row.id) })),
    issues: [...new Set(review.issues)],
  };
  let targetStructure: unknown;
  let structureWarning = "";
  try {
    if (new Set(groups.map(group => group.id)).size !== groups.length) throw new Error("构思编号重复");
    const groupIds = new Set(groups.map(group => group.id));
    if (featureRows.some(feature => feature.memberships.some(id => !groupIds.has(id)))) throw new Error("构思编号不存在");
    const indexId = (n: number) => {
      const sourceFeature = extracted.features[n - 1];
      const index = sourceFeature ? texts.indexOf(sourceFeature.text) : -1;
      if (index < 0) throw new Error("特征引用不存在");
      return `F${index + 1}`;
    };
    const sourcesFor = (ids: string[]) => [...new Set(featureRows.filter(row => ids.includes(row.id)).flatMap(row => row.sourceIds))];
    targetStructure = {
      sourceIds: [...rawBlocks.map(block => block.id), ...sections.map(section => section.id)],
      sourceBlocks: allBlocks,
      technicalUnitReview,
      features: featureRows.map(({ memberships, ...row }) => ({ ...row, attributionStatus: memberships.length ? "ASSIGNED" : "UNRESOLVED" })),
      schemeGroups: groups.map(group => ({ id: group.id, description: group.description, sourceIds: sourcesFor(featureRows.filter(row => row.memberships.includes(group.id)).map(row => row.id)), reviewStatus: "PENDING" })),
      memberships: featureRows.flatMap(row => row.memberships.map(schemeGroupId => ({ schemeGroupId, featureId: row.id, role: row.memberships.length > 1 ? "COMMON" : row.type === "CORE" ? "REQUIRED_CANDIDATE" : row.type === "UNDETERMINED" ? "UNDETERMINED" : "OPTIONAL", sourceIds: row.sourceIds }))),
      relations: (extracted.relations || []).flatMap((relation, i) => {
        const fromId = indexId(relation.from), toId = indexId(relation.to);
        if (fromId === toId) { extractionWarnings.push("重复特征归并后出现自引用关系，已移除并需人工核对。"); return []; }
        const references = relation.references || [];
        const citations = references.filter(ref => allBlocks.some(block => block.id === ref.sourceId && normalize(block.text).includes(normalize(ref.quote))));
        return [{ id: `R${i + 1}`, fromId, toId, type: relation.type, description: relation.description, logic: relation.logic || "UNKNOWN", uncertainty: relation.uncertainty, sourceIds: [...new Set(citations.map(ref => ref.sourceId))], citations, suggestedQuotes: references.filter(ref => !citations.includes(ref)).map(ref => ref.quote), sourceStatus: citations.length ? "LOCATED" : "UNLOCATED" }];
      }),
      alternatives: (extracted.alternatives || []).map((indices, i) => { const featureIds = indices.map(indexId); return { id: `ALT${i + 1}`, featureIds, sourceIds: sourcesFor(featureIds) }; }),
      targets: [],
    };
    // 模型关系仍是待核实候选；不能把章节归属当作原文语义证据。
    const { targetStructureSchema } = await import("../../../contracts/target-structure");
    targetStructure = targetStructureSchema.parse(targetStructure);

  } catch {
    const { targetStructureSchema } = await import("../../../contracts/target-structure");
    targetStructure = targetStructureSchema.parse({
      sourceIds: allBlocks.map(block => block.id), sourceBlocks: allBlocks, technicalUnitReview,
      features: featureRows.map(({ memberships, ...row }) => ({ ...row, type: "UNDETERMINED", attributionStatus: "UNRESOLVED" })),
      schemeGroups: [], memberships: [], relations: [], alternatives: [], targets: [],
    });
    structureWarning = "模型提取的结构数据未通过校验，已保留技术特征，请重新提取或调整特征层级。";
  }
  assertOperationActive();
  recordProcessSnapshot("report.features.boundaries", { outputHash: extractionFingerprint(featureRows.map(({ id, hierarchyLevel, parentFeatureId, unitIds }) => ({ id, hierarchyLevel, parentFeatureId, unitIds }))), policyVersion: FEATURE_EXTRACTION_POLICY_VERSION, itemCount: features.length });
  recordProcessSnapshot("report.features.final", { outputHash: extractionFingerprint({ features: featureRows, relations: extracted.relations, alternatives: extracted.alternatives }), policyVersion: FEATURE_EXTRACTION_POLICY_VERSION, itemCount: features.length });
  return { features, targetStructure, structureReviewRequired: featureRows.some(row => !row.memberships.length), warnings: extractionWarnings, structureWarning, qualityReviewCompleted };
}
