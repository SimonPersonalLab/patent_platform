import type { DisclosureState, ModelResult, SectionKey } from "../contracts";
import { resolveTechnicalSolutionQuotes } from "./technical-solution-policy";
import { updateTablePlacements, withoutTableMarkers } from "./disclosure-tables";

export const userChapterSections = [
  "techBackground",
  "beneficialEffects",
  "protectionPoints",
] as const;
export type UserChapterSection = (typeof userChapterSections)[number];
export const isUserChapterSection = (
  section: SectionKey,
): section is UserChapterSection =>
  (userChapterSections as readonly string[]).includes(section);

/** 附表标记只用于材料引文定位，不能当成可替换正文的优化稿。 */
export function isTableReferencePatch(patch: ModelResult["patches"][number]) {
  return withoutTableMarkers(patch.content) !== patch.content;
}

/** 浏览和采用旧版本建议时遵循同一规则，跳过历史遗留的提取补丁。 */
export function findDisclosureSuggestion(state: DisclosureState, section: SectionKey) {
  return state.suggestions.find(patch => patch.section === section && !isTableReferencePatch(patch));
}

export function getUserChapter(
  state: DisclosureState,
  section: UserChapterSection,
): string {
  const source = state.sources.findLast(
    (item) =>
      item.label === `用户编辑：${section}` ||
      item.label === `用户材料：${section}`,
  );
  return source?.text.trim() ? state.sections[section] : "";
}

/** 材料中的章节只复制可核验原文；已有用户稿保留，手动清空后不能用旧材料恢复。 */
export function applyExtractedUserChapters(
  state: DisclosureState,
  result: ModelResult,
): DisclosureState {
  const next = structuredClone(state);
  for (const patch of result.patches) {
    if (
      !isUserChapterSection(patch.section) ||
      getUserChapter(next, patch.section) ||
      !patch.sourceQuotes?.length
    )
      continue;
    const previous = next.sources.findLast(
      (item) =>
        item.label === `用户编辑：${patch.section}` ||
        item.label === `用户材料：${patch.section}`,
    );
    if (
      previous &&
      !previous.text.trim() &&
      patch.sourceQuotes.some(
        (quote) =>
          next.sources.findIndex((source) => source.id === quote.sourceId) <=
          next.sources.indexOf(previous),
      )
    )
      continue;
    const original = resolveTechnicalSolutionQuotes(next, patch.sourceQuotes);
    if (!original || original !== patch.content) continue;
    const content = withoutTableMarkers(original);
    next.sections[patch.section] = content;
    const placements = updateTablePlacements(next, patch.section, patch.sourceQuotes);
    if (placements) next.tablePlacements = placements;
    next.sources.push({
      id: `chapter:${patch.section}:${patch.sourceQuotes[0].sourceId}`,
      label: `用户材料：${patch.section}`,
      text: content,
    });
    if (!next.lockedSections.includes(patch.section))
      next.lockedSections.push(patch.section);
  }
  return next;
}
