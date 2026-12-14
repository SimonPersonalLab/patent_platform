import type { DisclosureState, SectionKey } from "../contracts";

export function solutionBlockLayout(blocks: DisclosureState["solutionBlocks"]) {
  return blocks?.map(block => ({ id: block.id, length: block.content.length }));
}

export function canUndoOptimization(state: DisclosureState, section: SectionKey): boolean {
  const undo = state.optimizationUndo?.[section];
  if (!undo || state.sections[section] !== undo.acceptedText) return false;
  if (section !== "technicalSolution") return true;
  const current = solutionBlockLayout(state.solutionBlocks);
  const accepted = undo.blockLayout;
  if (!accepted || !current) return accepted === current;
  return accepted.length === current.length && current.every((block, index) =>
    block.id === accepted[index].id && block.length === accepted[index].length,
  );
}
