import type { TableEvidence } from "../../../domain/table-evidence";
import { buildDisclosureSectionSuggestion } from "../section-optimization/service";

type BenefitsInput = {
  technicalBackground: string;
  technicalSolution: string;
  userDraft: string;
  instruction?: string;
  tables?: TableEvidence[];
};

export async function generateBeneficialEffects(
  params: BenefitsInput,
) {
  return buildDisclosureSectionSuggestion({
    section: "beneficialEffects",
    userDraft: params.userDraft,
    technicalSolution: params.technicalSolution,
    context: params.technicalBackground,
    instruction: params.instruction,
    tables: params.tables,
  });
}

export async function* streamBeneficialEffects(params: BenefitsInput) {
  yield (await generateBeneficialEffects(params)).content;
}
