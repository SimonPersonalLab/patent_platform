import {
  sectionLabels,
  type DisclosureState,
  type SectionKey,
} from "../contracts";

/** 修改一个章节后需要人工复核的关联章节。这里只记录影响，不自动覆盖正文。 */
const dependencies: Record<SectionKey, SectionKey[]> = {
  inventionName: [],
  contactPerson: [],
  applicationType: [],
  technicalField: ["techBackground", "technicalSolution"],
  techBackground: ["technicalSolution", "beneficialEffects", "protectionPoints"],
  technicalSolution: ["beneficialEffects", "protectionPoints"],
  beneficialEffects: ["protectionPoints"],
  protectionPoints: ["technicalSolution"],
};

export function sectionImpactsFor(
  section: SectionKey,
  status: "needs-review" | "suggested" = "needs-review",
): DisclosureState["sectionImpacts"] {
  return dependencies[section].map((affectedSection) => ({
    sourceSection: section,
    affectedSection,
    status,
    reason: `“${sectionLabels[section]}”已更新，请复核“${sectionLabels[affectedSection]}”中的对应描述。`,
  }));
}

/** 只移除原稿已经变化的本章建议。其他章节保留原建议，并标出依据变化。 */
export function updateSuggestionsAfterEdit(state: DisclosureState, section: SectionKey) {
  if (section === "technicalSolution") {
    delete state.solutionDetectionFailure;
    delete state.chapterReview;
  }
  const related = dependencies[section];
  state.suggestions = state.suggestions
    .filter(patch => patch.section !== section)
    .map(patch => related.includes(patch.section) ||
      (section === "technicalSolution" && patch.section === "techBackground")
      ? { ...patch, needsReview: true } : patch);
}

export function mergeSectionImpacts(
  existing: DisclosureState["sectionImpacts"],
  additions: DisclosureState["sectionImpacts"],
) {
  return [...existing, ...additions]
    .filter(
      (item, index, all) =>
        all.findIndex(
          (candidate) =>
            candidate.sourceSection === item.sourceSection &&
            candidate.affectedSection === item.affectedSection,
        ) === index,
    )
    .slice(-40);
}

/** 章节变更通知不属于技术方案或附图的检测问题。兼容已保存的历史通知。 */
export function isSectionImpactReminder(message: string): boolean {
  return (Object.keys(dependencies) as SectionKey[]).some(section =>
    sectionImpactsFor(section).some(impact => impact.reason === message),
  );
}
