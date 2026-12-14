import { z } from "zod";
import { searchPatents } from "@/modules/patent-search/server/services/patent-search/service";
import { parsePatentNumber, patentNumberForAnalysis } from "@/modules/patents/domain/patent-number";
import { reportWorkflowContextSchema, type ReportWorkflowContext } from "../contracts";
import { MAX_SELECTED_PATENTS } from "../domain/search-conditions";
import { parseDocumentSelection } from "../domain/document-selection";

export class ReportMaterialError extends Error {}

const inputSchema = z.object({
  technicalSolution: z.string().trim().min(20, "请填写至少 20 字的技术方案").max(50000),
  publicationNumbers: z.array(z.string().trim().min(1).max(40)).max(MAX_SELECTED_PATENTS),
  uploadedReferences: reportWorkflowContextSchema.shape.uploadedReferences.unwrap().default([]),
});

// 按用户给出的号码读取权威库原文。没有号码时仅使用上传件，不生成检索式或召回候选。
export async function prepareDirectReport(input: unknown, lookup = searchPatents) {
  const { technicalSolution, publicationNumbers, uploadedReferences } = inputSchema.parse(input);
  const items = await resolveReferences(publicationNumbers, uploadedReferences, [], lookup);
  const selection = parseDocumentSelection({
    selectedPatentIds: items.map(item => item.id), uploadedReferences, technicalSolution,
  }, items, true);
  return {
    disclosure: {
      inventionName: "", technicalField: "", technicalProblem: "", backgroundTechnology: "",
      technicalSolution, beneficialEffects: "", keyTechnicalFeatures: [],
      searchKeywords: [], ipcSuggestions: [], sourceTextLength: technicalSolution.length,
    },
    directReferences: {
      searchResult: { items, total: items.length, offset: 0, limit: MAX_SELECTED_PATENTS },
      selectedPatentIds: selection.selectedPatentIds,
      uploadedReferences: selection.uploadedReferences,
    },
  };
}

type Patents = NonNullable<ReportWorkflowContext["searchResult"]>["items"];

async function resolveReferences(publicationNumbers: string[], uploadedReferences: NonNullable<ReportWorkflowContext["uploadedReferences"]>,
  selected: Patents, lookup: typeof searchPatents) {
  const items: Patents = [];
  const seen = new Set(selected.map(patent => patentNumberForAnalysis(patent.docNumber, patent.kind) || patent.id));
  for (const number of publicationNumbers) {
    const parsed = parsePatentNumber(number);
    if (!parsed) throw new ReportMaterialError(`请检查公开号 ${number}`);
    const { items: matches } = await lookup({
      docNumber: parsed.normalized, limit: 2, includeTotal: false, timeoutMs: 10000,
    }, { backend: "postgres" });
    if (!matches.length) throw new ReportMaterialError(`未找到 ${number}，请核对公开号或上传该文献`);
    if (matches.length > 1) throw new ReportMaterialError(`${number} 对应多个版本，请填写含文献类型的完整公开号`);
    const [patent] = matches;
    const key = patentNumberForAnalysis(patent.docNumber, patent.kind) || patent.id;
    if (seen.has(key)) throw new ReportMaterialError(`${number} 已在对比文献中，请删除重复项`);
    seen.add(key);
    items.push({ ...patent, source: "database" });
  }
  for (const upload of uploadedReferences) {
    const number = patentNumberForAnalysis(upload.docNumber);
    if (!number) continue;
    if (seen.has(number)) throw new ReportMaterialError(`${number} 已在对比文献中，请删除重复项`);
    seen.add(number);
  }
  return items;
}

// 添加时仅返回列表所需的字段。生成报告时仍从库中重新核验。
export async function lookupPublications(numbers: string[], lookup = searchPatents) {
  const items = await resolveReferences(numbers, [], [], lookup);
  return items.map(({ title, docNumber, kind, pubDate }) => ({ title, docNumber, kind, pubDate }));
}

// 只信任当前任务中已保存的候选及服务端按号码核实的文献，不接受客户端提供的专利详情。
export async function prepareSelectedReferences(input: unknown, state: ReportWorkflowContext, lookup = searchPatents) {
  const form = inputSchema.extend({
    selectedPatentIds: reportWorkflowContextSchema.shape.selectedPatentIds.unwrap(),
    publicationNumbers: inputSchema.shape.publicationNumbers.default([]),
    technicalSolution: inputSchema.shape.technicalSolution.optional(),
  }).parse(input);
  const candidates = state.searchResult?.items || [];
  const selected = candidates.filter(patent => form.selectedPatentIds.includes(patent.id));
  if (form.selectedPatentIds.length + form.publicationNumbers.length > MAX_SELECTED_PATENTS)
    throw new ReportMaterialError("已选专利和公开号合计最多 10 篇");
  const added = await resolveReferences(form.publicationNumbers, form.uploadedReferences, selected, lookup);
  const additionalPatents = added.filter(item => !candidates.some(patent => patent.id === item.id));
  const selection = parseDocumentSelection({
    ...form, selectedPatentIds: [...form.selectedPatentIds, ...added.map(item => item.id)],
  }, [...candidates, ...additionalPatents], !!(state.manualSearch || state.directReport));
  return { ...selection, additionalPatents };
}
