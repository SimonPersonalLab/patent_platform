import { z } from "zod";
import type { ReportWorkflowContext } from "../contracts";

export const targetCategoryEditsSchema = z.array(z.object({
  targetId: z.string(), documentId: z.string(),
  category: z.enum(["X", "Y", "A", "EXCLUDE", "REVIEW_REQUIRED"]),
})).max(1000);

export function applyTargetCategoryEdits(
  current: ReportWorkflowContext["agentTargetClassifications"], edits: z.infer<typeof targetCategoryEditsSchema>,
) {
  if (!current) return current;
  return { ...current, outputs: current.outputs.map(output => ({ ...output, results: output.results.map(result => {
    const edit = edits.find(item => item.targetId === output.targetId && item.documentId === result.documentId);
    return edit ? { ...result, classification: { ...result.classification, category: edit.category } } : result;
  }) })) };
}
