import { buildDisclosureSectionSuggestion } from "../section-optimization/service";

type BackgroundInput = {
  inventionName: string;
  technicalField: string;
  existingProblems: string;
  userDraft: string;
  technicalSolution: string;
  backgroundFindings?: string;
  instruction?: string;
};

export async function generateBackground(
  params: BackgroundInput,
) {
  return buildDisclosureSectionSuggestion({
    section: "techBackground",
    userDraft: params.userDraft,
    technicalSolution: params.technicalSolution,
    backgroundFindings: params.backgroundFindings,
    context: JSON.stringify({
      inventionName: params.inventionName,
      technicalField: params.technicalField,
      existingProblems: params.existingProblems,
    }),
    instruction: params.instruction,
  });
}

export async function* streamBackground(params: BackgroundInput) {
  yield (await generateBackground(params)).content;
}
