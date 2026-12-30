import { z } from "zod";
import { reportWorkflowContextSchema } from "../contracts";

// 直接填写或替换方案时，不能沿用另一份交底书的特征和原文证据。
export function solutionDisclosure(technicalSolution: string) {
  return {
    inventionName: "", technicalField: "", technicalProblem: "", backgroundTechnology: "",
    technicalSolution, beneficialEffects: "", keyTechnicalFeatures: [],
    searchKeywords: [], ipcSuggestions: [], sourceTextLength: technicalSolution.length,
  };
}

// 在领取审批之前核对当前任务的候选范围。历史任务也必须明确勾选后才能继续。
export function parseDocumentSelection(
  input: unknown,
  candidates: ReadonlyArray<{ id: string }>,
  needsSolution = false,
) {
  const available = new Set(candidates.map(({ id }) => id));
  return z.object({
    selectedPatentIds: reportWorkflowContextSchema.shape.selectedPatentIds.unwrap(),
    uploadedReferences: reportWorkflowContextSchema.shape.uploadedReferences.unwrap().default([]),
    technicalSolution: z.string().trim().min(20).max(50000).optional(),
  }).superRefine(({ selectedPatentIds, uploadedReferences, technicalSolution }, ctx) => {
    const invalid = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (!selectedPatentIds.length && !uploadedReferences.length) invalid("请先勾选专利或补充对比文献");
    if (new Set(selectedPatentIds).size !== selectedPatentIds.length ||
        selectedPatentIds.some(id => !available.has(id))) invalid("勾选的专利重复或不在本次检索结果中");
    if (uploadedReferences.some(item => available.has(item.id)) ||
        new Set(uploadedReferences.map(item => item.id)).size !== uploadedReferences.length)
      invalid("补充文献编号重复");
    if (needsSolution && !technicalSolution) invalid("请补充需要比对的技术方案");
  }).parse(input);
}
