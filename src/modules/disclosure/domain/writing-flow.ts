import type {
  DisclosureCommand,
  DisclosureState,
  SectionKey,
} from "../contracts";
import { mergeSectionImpacts, sectionImpactsFor } from "./dependencies";
import { isUserChapterSection } from "./chapter-policy";
import { remapImageOffsets } from "./inline-image-layout";
import { reflowDisclosureProse } from "./prose-layout";
import { canUndoOptimization, solutionBlockLayout } from "./optimization-undo";

export const writingSteps = [
  "基本信息",
  "技术背景",
  "技术方案",
  "有益效果",
  "生成文档",
] as const;

/** 第二版流程为方案在前，读取历史草稿时保持正在编辑的章节。 */
export function getDisclosureWritingStep(state: DisclosureState): number {
  if (state.writingStep !== undefined) {
    if (state.writingFlowVersion === 2) {
      if (state.writingStep === 1) return 2;
      if (state.writingStep === 2) return 1;
    }
    return state.writingStep;
  }
  return state.sections.beneficialEffects && state.sections.protectionPoints
    ? 3
    : state.sections.technicalSolution
      ? 2
      : state.sections.techBackground
        ? 1
        : 0;
}

/** 内容已提取不代表用户已审查；仅记录用户逐步前进到达的位置。 */
export function getDisclosureReviewedStep(state: DisclosureState): number {
  return (
    (state.reviewedStep === 1 && state.writingFlowVersion === 2 ? 2 : state.reviewedStep) ??
    (state.writingStep === undefined ? 0 : getDisclosureWritingStep(state))
  );
}

/** 首次从背景进入技术方案时检查已有材料，返回时不重复触发。 */
export function shouldCheckOnFirstSolutionEntry(state: DisclosureState, targetStep: number): boolean {
  return targetStep === 2 &&
    getDisclosureWritingStep(state) === 1 &&
    getDisclosureReviewedStep(state) < 2 &&
    (!!state.sections.technicalSolution.trim() || state.images.length > 0);
}

/** JSONB 返回的对象字段顺序可能变化，草稿比较只关心内容及数组顺序。 */
export function writingDraftKey(draft: unknown): string {
  return JSON.stringify(draft, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

/** 流程门槛只检查是否填写；方案简短、图片或检测警告不阻断步骤。 */
export function missingWritingFields(
  state: DisclosureState,
  step: number,
): SectionKey[] {
  const fields: SectionKey[] =
    step >= 1
      ? ["inventionName", "contactPerson", "applicationType", "technicalField"]
      : [];
  if (step >= 2) fields.push("techBackground");
  if (step >= 3) fields.push("technicalSolution");
  if (step >= 4) fields.push("beneficialEffects", "protectionPoints");
  return fields.filter((field) => !state.sections[field].trim());
}

/** 用户保存仅更新填写内容和步骤，不调用任何生成服务。 */
export function saveDisclosureWritingStep(
  state: DisclosureState,
  command: DisclosureCommand,
): DisclosureState {
  const next = structuredClone(state);
  next.writingStep = getDisclosureWritingStep(state);
  next.writingFlowVersion = 3;
  const sections = { ...command.sections };
  if (command.solutionBlocks) {
    next.solutionBlocks = command.solutionBlocks;
    sections.technicalSolution = command.solutionBlocks
      .map((block) => block.content)
      .join("\n");
    if (command.solutionBlocks.length === 1 &&
        sections.technicalSolution === state.sections.technicalSolution &&
        canUndoOptimization(state, "technicalSolution")) {
      const undo = next.optimizationUndo?.technicalSolution;
      if (undo) undo.blockLayout = solutionBlockLayout(next.solutionBlocks);
    }
  }
  for (const [field, text] of Object.entries(sections) as [
    SectionKey,
    string,
  ][]) {
    const previousText = state.sections[field];
    if (previousText === text) continue;
    const previousBlocks = field === "technicalSolution" ? state.solutionBlocks : undefined;
    const reflowedBlocks = previousBlocks?.map(block => ({ ...block, content: reflowDisclosureProse(block.content).text }));
    const layoutOnly = reflowedBlocks?.length && previousBlocks?.map((block) => block.content).join("\n") === previousText
      ? reflowedBlocks.map(block => block.content).join("\n") === text
      : reflowDisclosureProse(previousText).text === text;
    if (field === "technicalSolution") {
      if (!layoutOnly && next.solutionRevisionBase === undefined) next.solutionRevisionBase = previousText;
      if (!command.solutionBlocks) next.solutionBlocks = [{ id: "solution", content: text }];
      next.images = remapImageOffsets(next.images, previousText, text);
    }
    Object.assign(next.sections, { [field]: text });
    if (layoutOnly) {
      const undo = next.optimizationUndo?.[field];
      const sameBlocks = field !== "technicalSolution" ||
        (reflowedBlocks?.length === next.solutionBlocks?.length && reflowedBlocks?.every((block, index) =>
          block.id === next.solutionBlocks?.[index]?.id && block.content === next.solutionBlocks[index].content,
        ));
      const mergedSolution = field === "technicalSolution" && next.solutionBlocks?.length === 1;
      if (undo && (sameBlocks || mergedSolution) && canUndoOptimization(state, field)) {
        undo.acceptedText = text;
        if (field === "technicalSolution") undo.blockLayout = solutionBlockLayout(next.solutionBlocks);
      }
      continue;
    }
    if (
      text.trim() &&
      ["techBackground", "beneficialEffects", "protectionPoints"].includes(
        field,
      )
    )
      next.generatedSections = [
        ...new Set([...(next.generatedSections || []), field]),
      ];
    const label = `用户编辑：${field}`;
    const referencedSources = new Set([
      ...next.facts.map((fact) => fact.sourceId),
      ...(next.technicalSolutionQuotes || []).map((quote) => quote.sourceId),
    ]);
    // 历史原稿已有版本快照；自动保存只保留当前编辑原文及仍被引文引用的旧来源。
    next.sources = next.sources.filter(
      (source) => source.label !== label || referencedSources.has(source.id),
    );
    next.sources.push({
      id: `${command.operationId}:${field}`,
      label,
      text,
    });
    if (!next.lockedSections.includes(field)) next.lockedSections.push(field);
    next.suggestions = next.suggestions.filter(
      (patch) =>
        patch.section !== field &&
        !(field === "technicalSolution" && isUserChapterSection(patch.section)),
    );
    next.sectionImpacts = mergeSectionImpacts(
      next.sectionImpacts,
      sectionImpactsFor(field),
    );
  }
  if (command.keywords) next.keywords = command.keywords;
  if (command.captions)
    next.images = next.images.map((image) => {
      const update = command.captions?.find(
        (item) => item.id === image.id,
      );
      const caption = update?.caption;
      return caption === undefined || caption === image.caption
        ? { ...image, ...(update?.textOffset !== undefined ? { textOffset: update.textOffset } : {}) }
        : { ...image, caption, ...(update?.textOffset !== undefined ? { textOffset: update.textOffset } : {}), review: undefined };
    });
  if (command.writingStep !== undefined) {
    const reviewed = getDisclosureReviewedStep(state);
    if (command.writingStep > reviewed + 1)
      throw new Error("请逐步审查内容并点击下一步，不能跳过未审查步骤");
    if (
      command.writingStep > getDisclosureWritingStep(state) &&
      missingWritingFields(next, command.writingStep).length
    )
      throw new Error("请完成当前步骤的必填内容");
    next.writingStep = command.writingStep;
    next.reviewedStep =
      command.writingStep > getDisclosureWritingStep(state)
        ? Math.max(reviewed, command.writingStep)
        : reviewed;
  }
  return next;
}
