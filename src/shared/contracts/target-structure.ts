import { z } from "zod";

const id = z.string().trim().min(1);
const sourceIds = z.array(id);
const normalizeSource = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "").replace(/[‐‑–—−]/g, "-");
// 历史报告可能含有关系标签；新提取结果以自然语言描述为主，不限定标签集合。
export const featureRelationTypeSchema = z.string().trim().min(1).max(100);

/** 候选构思并非法律意义上的独立发明，评价对象须另行构造。 */
export const targetStructureSchema = z.object({
  sourceIds: z.array(id).min(1),
  sourceBlocks: z.array(z.object({ id, text: z.string().min(1), locator: z.string().min(1) })).optional(),
  technicalUnitReview: z.object({
    units: z.array(z.object({ id, text: z.string().min(1), references: z.array(z.object({ sourceId: id, quote: z.string().min(1) })), uncertainties: z.array(z.string()), featureIds: z.array(id) })),
    issues: z.array(z.string()),
  }).optional(),
  sourceCoverage: z.object({
    sourceIds: z.array(id),
    initialInput: z.enum(["INCLUDED", "UNAVAILABLE"]),
    reviewScope: z.literal("SOLUTION_AND_PROTECTION"),
    totalChunks: z.number().int().nonnegative(),
    attemptedChunks: z.number().int().nonnegative(),
    completedChunks: z.number().int().nonnegative(),
    failedChunks: z.number().int().nonnegative(),
    unreviewedChunks: z.number().int().nonnegative(),
    limitations: z.array(z.string().min(1).max(500)).max(12),
  }).optional(),
  commonKnowledge: z.array(z.object({ id, title: z.string().trim().min(1), locator: z.string().trim().min(1), text: z.string().trim().min(1), publicationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), confirmed: z.boolean() })).default([]),
  features: z.array(z.object({ id, text: z.string().trim().min(1), originalText: z.string().optional(), sourceIds, citations: z.array(z.object({ sourceId: id, quote: z.string().trim().min(1) })).optional(), suggestedQuotes: z.array(z.string()).optional(), sourceStatus: z.enum(["LOCATED", "UNLOCATED", "USER_SUPPLIED"]).optional(), reviewStatus: z.enum(["PENDING", "CONFIRMED", "MODIFIED"]).optional(), hierarchyLevel: z.enum(["L1", "L2", "UNKNOWN"]).optional(), unitIds: z.array(id).optional(), type: z.enum(["CORE", "ADDITIONAL", "ALTERNATIVE", "DETAIL", "UNDETERMINED"]), featureKinds: z.array(z.enum(["STRUCTURE", "CONNECTION", "METHOD", "CONTROL", "ALGORITHM", "PARAMETER", "FUNCTION"])).max(7).optional(), importanceCandidate: z.enum(["CORE", "IMPORTANT", "BASIC", "ADDITIONAL", "EMBODIMENT", "UNDETERMINED"]).optional(), featureLevel: z.enum(["SYSTEM", "MODULE", "PROCESS", "SUBFEATURE", "UNKNOWN"]).optional(), parentFeatureId: id.optional(), parameters: z.array(z.object({ name: z.string().max(200), value: z.string().max(200), unit: z.string().max(80).optional(), operator: z.string().max(80).optional() })).max(20).optional(), uncertainties: z.array(z.string().min(1).max(500)).max(10).optional(), technicalDetails: z.object({ subject: z.string().max(500).optional(), object: z.string().max(500).optional(), action: z.string().max(500).optional(), condition: z.string().max(500).optional(), relationship: z.string().max(500).optional(), effect: z.string().max(500).optional() }).optional(), attributionStatus: z.enum(["ASSIGNED", "UNRESOLVED"]) })).min(1),
  schemeGroups: z.array(z.object({ id, description: z.string().trim().min(1), sourceIds, reviewStatus: z.enum(["PENDING", "CONFIRMED", "UNCERTAIN"]) })),
  memberships: z.array(z.object({ featureId: id, schemeGroupId: id, role: z.enum(["COMMON", "REQUIRED_CANDIDATE", "OPTIONAL", "UNDETERMINED"]), sourceIds })),
  relations: z.array(z.object({ id, fromId: id, toId: id, type: featureRelationTypeSchema.optional(), sourceIds, description: z.string().trim().min(1).max(500).optional(), logic: z.enum(["AND", "OR", "SEQUENCE", "CONDITIONAL", "UNKNOWN", "NOT_APPLICABLE"]).optional(), citations: z.array(z.object({ sourceId: id, quote: z.string().trim().min(1) })).max(8).optional(), suggestedQuotes: z.array(z.string().max(4000)).max(8).optional(), sourceStatus: z.enum(["LOCATED", "UNLOCATED"]).optional(), uncertainty: z.string().max(500).optional() })),
  alternatives: z.array(z.object({ id, featureIds: z.array(id).min(2), sourceIds })),
  targets: z.array(z.object({ id, kind: z.enum(["DRAFT_TARGET", "CLAIM"]), featureIds: z.array(id).min(1), relationIds: z.array(id), confirmationStatus: z.enum(["CONFIRMED", "UNCONFIRMED"]), referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })),
}).superRefine((data, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  const unique = (values: string[]) => new Set(values).size === values.length;
  for (const values of [data.sourceIds, data.features.map(x => x.id), data.schemeGroups.map(x => x.id), data.relations.map(x => x.id), data.alternatives.map(x => x.id), data.targets.map(x => x.id)])
    if (!unique(values)) issue("编号重复");
  const sources = new Set(data.sourceIds), features = new Set(data.features.map(x => x.id));
  if (!unique(data.commonKnowledge.map(item => item.id))) issue("公知常识证据编号重复");
  if (data.sourceBlocks && (!unique(data.sourceBlocks.map(item => item.id)) || data.sourceBlocks.some(item => !sources.has(item.id)))) issue("来源文本编号无效");
  if (data.sourceCoverage) {
    const coverage = data.sourceCoverage;
    if (!unique(coverage.sourceIds) || coverage.sourceIds.some(source => !sources.has(source))) issue("覆盖记录来源编号无效");
    if (coverage.attemptedChunks !== coverage.completedChunks + coverage.failedChunks || coverage.totalChunks !== coverage.attemptedChunks + coverage.unreviewedChunks) issue("覆盖记录块数不一致");
  }
  const groups = new Set(data.schemeGroups.map(x => x.id)), relations = new Set(data.relations.map(x => x.id));
  for (const item of [...data.features, ...data.schemeGroups, ...data.memberships, ...data.relations, ...data.alternatives])
    if (item.sourceIds.some(source => !sources.has(source))) issue("来源编号不存在");
  for (const feature of data.features) {
    if (feature.parentFeatureId && (!features.has(feature.parentFeatureId) || feature.parentFeatureId === feature.id)) issue("父级特征编号无效");
    const visited = new Set([feature.id]);
    let parent = feature.parentFeatureId;
    while (parent) { if (visited.has(parent)) { issue("父子特征存在循环"); break; } visited.add(parent); parent = data.features.find(item => item.id === parent)?.parentFeatureId; }
    for (const citation of feature.citations || []) {
      const block = data.sourceBlocks?.find(item => item.id === citation.sourceId);
      if (!block || citation.sourceId.startsWith("USER-") || !feature.sourceIds.includes(citation.sourceId) || !normalizeSource(block.text).includes(normalizeSource(citation.quote))) issue("特征引用无法在对应来源中回查");
    }
    if (feature.sourceStatus === "LOCATED" && !feature.citations?.length) issue("已定位的特征缺少原文引用");
  }
  for (const item of data.memberships)
    if (!features.has(item.featureId) || !groups.has(item.schemeGroupId)) issue("特征归属引用不存在");
  for (const feature of data.features) {
    const assigned = data.memberships.some(item => item.featureId === feature.id);
    if ((feature.attributionStatus === "ASSIGNED") !== assigned) issue("特征归属状态不一致");
  }
  for (const item of data.relations) {
    if (!features.has(item.fromId) || !features.has(item.toId) || item.fromId === item.toId) issue("技术关系引用不存在或重复");
    if (!item.type && !item.description) issue("技术关系缺少描述");
    for (const citation of item.citations || []) {
      const block = data.sourceBlocks?.find(source => source.id === citation.sourceId);
      if (!block || citation.sourceId.startsWith("USER-") || !item.sourceIds.includes(citation.sourceId) || !normalizeSource(block.text).includes(normalizeSource(citation.quote))) issue("技术关系引用无法在对应来源中回查");
    }
    if (item.sourceStatus === "LOCATED" && !item.citations?.length) issue("已定位关系缺少原文引用");
  }
  for (const item of data.alternatives)
    if (!unique(item.featureIds) || item.featureIds.some(feature => !features.has(feature))) issue("替代分支引用无效");
  for (const target of data.targets) {
    if (!unique(target.featureIds) || target.featureIds.some(feature => !features.has(feature)) || target.relationIds.some(relation => !relations.has(relation))) issue("评价对象引用无效");
    if (target.confirmationStatus === "CONFIRMED" && data.features.some(feature => target.featureIds.includes(feature.id) && feature.reviewStatus !== undefined && feature.reviewStatus !== "CONFIRMED")) issue("评价对象包含尚未确认的特征");
    for (const group of data.alternatives)
      if (group.featureIds.filter(feature => target.featureIds.includes(feature)).length > 1) issue("评价对象同时包含互斥分支");
    for (const relation of data.relations.filter(item => target.relationIds.includes(item.id)))
      if (!target.featureIds.includes(relation.fromId) || !target.featureIds.includes(relation.toId)) issue("评价对象缺少关系端点");
  }
});

export type TargetStructure = z.infer<typeof targetStructureSchema>;
