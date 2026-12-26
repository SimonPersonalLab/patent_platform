import type { TableEvidence } from "../../../domain/table-evidence";
import { buildDisclosureSectionSuggestion } from "../section-optimization/service";

type ProtectionInput = {
  technicalBackground: string;
  technicalSolution: string;
  beneficialEffects?: string;
  userDraft: string;
  instruction?: string;
  tables?: TableEvidence[];
};

export async function generateProtectionPoints(
  params: ProtectionInput,
) {
  return buildDisclosureSectionSuggestion({
    section: "protectionPoints",
    userDraft: params.userDraft,
    technicalSolution: params.technicalSolution,
    context: JSON.stringify({ technicalBackground: params.technicalBackground, beneficialEffects: params.beneficialEffects || "" }),
    instruction: params.instruction,
    tables: params.tables,
  });
}

export async function* streamProtectionPoints(params: ProtectionInput) {
  yield (await generateProtectionPoints(params)).content;
}
