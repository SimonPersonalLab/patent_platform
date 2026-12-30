import { chapterTables, tableClaimIssues } from "../domain/table-evidence";
import { figureInput, reusableFigure, invalidateChangedFigures } from "./services/image-detection/context";
import { withFigureProgress } from "./services/image-detection/progress";
import { mastra } from "../../../bootstrap/mastra";
import { traceStage } from "@/infrastructure/observability/process-trace";
import { assertOperationActive, bindOperationAlias, onOperationCancel } from "@/infrastructure/operations/cancellation";
import { stateSchema, type DisclosureCommand, type DisclosureState } from "../contracts";
import { mergeSectionImpacts, sectionImpactsFor, updateSuggestionsAfterEdit } from "../domain/dependencies";
import { saveDisclosureWritingStep } from "../domain/writing-flow";
import { remapImageOffsets, remapTableOffsets } from "../domain/inline-image-layout";
import { findDisclosureSuggestion, isUserChapterSection } from "../domain/chapter-policy";
import { disclosureMaterialLength } from "../domain/disclosure-tables";
import { TableInputError, updatePastedTables } from "../domain/pasted-tables";
import { mapWithConcurrency } from "./concurrency";
import { canUndoOptimization, solutionBlockLayout } from "../domain/optimization-undo";
import {
  analyzeDisclosurePatentEvidence,
  runDisclosurePatentSearch,
} from "./patent-search";
import { checkDisclosure } from "../domain/quality";
import {
  getUserTechnicalSolution,
  inspectTechnicalSolution,
  isTechnicalSolutionPolish,
} from "../domain/technical-solution-policy";
import {
  claimDisclosure,
  commitDisclosure,
  failDisclosure,
  cancelDisclosure,
  getDisclosureTask,
  getDisclosureVersion,
  getDisclosureAsset,
  renewDisclosureLease,
  saveFigureProgress,
} from "./task-service";

export class DisclosureRequestError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function executeDisclosure(
  resourceId: string,
  id: string,
  command: DisclosureCommand,
) {
  const current = await traceStage("disclosure.read_current_version", () =>
    getDisclosureTask(resourceId, id),
  );
  if (!current) throw new DisclosureRequestError("交底书不存在或已过期", 404);
  if (current.lastOperationId === command.operationId) return current;
  const task = await traceStage("disclosure.claim_task", () =>
    claimDisclosure(resourceId, id, command),
  );
  if (!task)
    throw new DisclosureRequestError(
      "任务正在处理或版本已更新，请重新加载后继续",
      409,
    );
  let renewing = false;
  const leaseTimer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void renewDisclosureLease(resourceId, id, command.operationId)
      .catch(() => {})
      .finally(() => {
        renewing = false;
      });
  }, 30000);
  try {
    bindOperationAlias(resourceId, command.operationId);
    await onOperationCancel(async () => {
      clearInterval(leaseTimer);
      await cancelDisclosure(resourceId, id, command.operationId);
    });
    assertOperationActive();
    let state = stateSchema.parse(task.state);
    if (command.source) {
      state.sources.push(command.source);
      // 重新导入只预填内容，必须从基本信息重新逐步审查。
      state.writingStep = 0;
      state.reviewedStep = 0;
      state.writingFlowVersion = 3;
    }
    if (command.images?.length) state.images.push(...command.images);
    if (command.message) {
      state.sources.push({
        id: command.operationId,
        label: "用户补充",
        text: command.message,
      });
      state.messages.push({
        id: command.operationId,
        role: "user",
        text: command.message,
      });
    }
    if (command.action === "paste-table" || command.action === "remove-table") {
      try {
        updatePastedTables(state, command);
      } catch (error) {
        if (error instanceof TableInputError) throw new DisclosureRequestError(error.message, 400);
        throw error;
      }
    }
    if (
      state.sources.reduce((sum, source) => sum + disclosureMaterialLength(source), 0) >
      150000
    )
      throw new DisclosureRequestError(
        "累计材料超过 15 万字，请新建任务并使用精简材料",
        413,
      );
    if (
      [
        "message",
        "draft",
        "revise",
        "check",
        "check-solution",
        "generate-background",
        "generate-benefits",
        "optimize-solution",
        "explain-terms",
        "check-images",
      ].includes(command.action)
    ) {
      stateSchema.parse(state);
      const imageId = command.action === "check-images" ? command.imageId : undefined;
      const images = imageId ? state.images.filter(image => image.id === imageId) : state.images;
      if (imageId && !images.length) throw new DisclosureRequestError("图片已移除，请刷新后重试。", 404);
      const imageAssets = command.action === "check-solution" || command.action === "check-images" ||
        (command.action === "optimize-solution" && command.solutionScope !== "text")
        ? (
            await mapWithConcurrency(
              images.filter(image => imageId || !reusableFigure(image, figureInput(state,image).checkKey)),
              4,
              async (image) => {
                const asset = await getDisclosureAsset(
                  resourceId,
                  id,
                  image.id,
                );
                if (!asset || !["image/png", "image/jpeg"].includes(asset.mime))
                  return null;
                return {
                  id: image.id,
                  mime: asset.mime as "image/png" | "image/jpeg",
                  base64: asset.data.toString("base64"),
                };
              },
            )
          ).filter((item) => item !== null)
        : undefined;
      const run = await mastra.getWorkflow("disclosureWorkflow").createRun();
      const result = await traceStage("disclosure.workflow", () =>
        withFigureProgress(
          (image, phase) => saveFigureProgress(resourceId, id, command,
            state.images.findIndex(item => item.id === image.id), image, phase),
          () => run.start({ inputData: { state, command, imageAssets } }),
        ),
      );
      if (result.status !== "success") throw new Error("交底书生成步骤失败");
      state = stateSchema.parse(result.result);
    } else {
      if (command.action === "save-step")
        state = saveDisclosureWritingStep(state, command);
      if (command.action === "dismiss-suggestion")
        state.suggestions = state.suggestions.filter(patch => patch.section !== command.section);
      if (command.action === "restore") {
        const snapshot = await getDisclosureVersion(
          resourceId,
          id,
          command.restoreVersion!,
        );
        if (!snapshot) throw new DisclosureRequestError("历史版本不存在", 404);
        state = stateSchema.parse(snapshot);
      }
      if (command.action === "edit" || command.action === "accept" || command.action === "undo-optimization") {
        const section = command.section!;
        const before = state.sections[section];
        const suggestion = findDisclosureSuggestion(state, section);
        let snapshot: DisclosureState | undefined;
        if (command.action === "undo-optimization") {
          const undo = state.optimizationUndo?.[section];
          if (!undo || !canUndoOptimization(state, section))
            throw new DisclosureRequestError("该章节已修改或没有可撤销的优化记录", 409);
          const previous = await getDisclosureVersion(resourceId, id, undo.previousVersion);
          if (!previous) throw new DisclosureRequestError("找不到采用优化前的版本", 409);
          snapshot = stateSchema.parse(previous);
        }
        const content =
          command.action === "edit"
            ? command.content!
            : snapshot ? snapshot.sections[section] : suggestion?.content;
        if (content === undefined)
          throw new DisclosureRequestError("修改建议已失效", 409);
        if (command.action === "accept") {
          const conflict = tableClaimIssues(chapterTables(state, section), content)[0];
          if (conflict) throw new DisclosureRequestError("附表核对未通过，已保留原稿。" + conflict, 409);
        }
        if (section === "technicalSolution" && command.action === "accept") {
          const original = getUserTechnicalSolution(state);
          if (
            !inspectTechnicalSolution(original).ready ||
            !isTechnicalSolutionPolish(original, content) ||
            (suggestion?.solutionBlocks &&
              suggestion.solutionBlocks.map((block) => block.content).join("\n") !== content)
          )
            throw new DisclosureRequestError(
              "该建议包含技术内容变化或缺少用户原文，不能采用。请自行填写技术方案后再进行语言和格式优化。",
              400,
            );
        }
        remapTableOffsets(state, section, before, content);
        Object.assign(state.sections, { [section]: content });
        if (section === "technicalSolution") {
          const remapped = remapImageOffsets(state.images, before, content);
          if (snapshot) {
            const priorOffsets = new Map(snapshot.images.map(image => [image.id, image.textOffset]));
            const acceptedOffsets = new Map(remapImageOffsets(snapshot.images, content, before)
              .map(image => [image.id, image.textOffset]));
            state.images = remapped.map((image, index) =>
              priorOffsets.has(image.id) && acceptedOffsets.get(image.id) === state.images[index].textOffset
                ? { ...image, textOffset: priorOffsets.get(image.id) }
                : image,
            );
            state.solutionBlocks = snapshot.solutionBlocks;
            state.solutionRevisionBase = snapshot.solutionRevisionBase;
          } else {
            state.images = remapped;
            if (state.solutionRevisionBase === undefined && content !== before)
              state.solutionRevisionBase = before;
            state.solutionBlocks = command.action === "accept" && suggestion?.solutionBlocks
              ? suggestion.solutionBlocks : [{ id: "solution", content }];
          }
        } else if (isUserChapterSection(section)) {
          if (snapshot)
            state.chapterRevisionBases = { ...state.chapterRevisionBases, [section]: snapshot.chapterRevisionBases?.[section] };
          else if (command.action === "accept" && content !== before)
            state.chapterRevisionBases = { ...state.chapterRevisionBases, [section]: before };
        }
        if (snapshot) delete state.optimizationUndo?.[section];
        else if (command.action === "accept" && content !== before)
          state.optimizationUndo = {
            ...state.optimizationUndo,
            [section]: {
              previousVersion: command.baseVersion,
              acceptedText: content,
              blockLayout: section === "technicalSolution" ? solutionBlockLayout(state.solutionBlocks) : undefined,
            },
          };
        if (!state.lockedSections.includes(section))
          state.lockedSections.push(section);
        updateSuggestionsAfterEdit(state, section);
        if (command.action === "edit")
          state.sources.push({
            id: command.operationId,
            label: `用户编辑：${section}`,
            text: content,
          });
        state.questions = [];
        state.sectionImpacts = mergeSectionImpacts(
          state.sectionImpacts.filter(
            (impact) => impact.affectedSection !== section,
          ),
          sectionImpactsFor(section),
        );
      }
      if (command.action === "image") state.images.push(command.image!);
      if (command.action === "remove-image")
        state.images = state.images.filter(
          (image) => image.id !== command.imageId,
        );
      if (command.action === "search-patents") {
        const search = await runDisclosurePatentSearch({
          id: command.operationId,
          keywords: command.search!.keywords,
          limit: command.search!.limit,
        });
        state.patentSearches = [search, ...state.patentSearches].slice(0, 5);
        state.messages.push({
          id: command.operationId,
          role: "assistant",
          text: `已按“${search.keywords.join("、")}”检索到 ${search.total} 件相关专利，当前展示前 ${search.items.length} 件。检索结果是外部证据，不会自动写入技术方案。`,
        });
      }
      if (command.action === "analyze-patents") {
        const insight = await analyzeDisclosurePatentEvidence({
          id: command.operationId,
          state,
          searchId: command.searchId!,
          patentIds: command.patentIds!,
        });
        state.patentInsights = [
          insight,
          ...state.patentInsights.filter(
            (item) => item.searchId !== insight.searchId,
          ),
        ].slice(0, 10);
        state.messages.push({
          id: command.operationId,
          role: "assistant",
          text: "已生成基于所选检索专利的背景与差异说明建议。请逐项审阅后，手动载入背景章节或自行编辑；技术方案不会被此操作改写。",
        });
      }
      state.suggestions = state.suggestions.filter(
        (patch) =>
          patch.section !== "technicalSolution" ||
          (inspectTechnicalSolution(getUserTechnicalSolution(state)).ready &&
            isTechnicalSolutionPolish(
              getUserTechnicalSolution(state),
              patch.content,
            )),
      );
      invalidateChangedFigures(state);
      state.issues = checkDisclosure(state);
      state.stage = state.issues.length ? "draft" : "ready";
    }
    state = stateSchema.parse(state);
    assertOperationActive();
    return await traceStage("disclosure.commit_version", () =>
      commitDisclosure(resourceId, id, command, state),
    );
  } catch (error) {
    await failDisclosure(resourceId, id, command.operationId);
    throw error;
  } finally {
    clearInterval(leaseTimer);
  }
}
