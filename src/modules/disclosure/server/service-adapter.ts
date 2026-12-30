import { generateBackground } from "@/modules/disclosure/server/services/background-generation/service";
import { detectionFailureReason } from '../domain/detection-failure';
import { recordProcessError } from '@/infrastructure/observability/process-trace';
import { generateBeneficialEffects } from "@/modules/disclosure/server/services/beneficial-effect-generation/service";
import { analyzeDisclosureProblems } from "@/modules/disclosure/server/services/problem-detection/service";
import { optimizeProposalText } from "@/modules/disclosure/server/services/proposal-text-optimization/service";
import { generateProtectionPoints } from "@/modules/disclosure/server/services/pre-protection-point-generation/service";
import { organizeDisclosureMaterials } from "@/modules/disclosure/server/services/material-organization/service";
import { generateKeywordsExplanation } from "@/modules/disclosure/server/services/explanation-of-keywords/service";
import { detectImageProperties } from "@/modules/disclosure/server/services/image-detection/service";
import { ImageDetectionError, withImageDetectionBudget } from "@/modules/disclosure/server/services/image-detection/attempt";
import { figureConcurrency } from "@/infrastructure/ai/runtime-config";
import { figureInput, reusableFigure } from "./services/image-detection/context";
import { reportFigure } from "./services/image-detection/progress";
import { FigureInputError } from "./services/image-detection/prepare";
import { imageSize } from "./images";
import { imageFormatSchema, passesImageFormat } from "../domain/image-format-policy";
import { z } from "zod";
import { keywordDefinitionsSchema, imageReviewSchema } from "../contracts";
import type {
  DisclosureCommand,
  DisclosureState,
  ModelResult,
  SectionKey,
} from "../contracts";
import {
  getUserTechnicalSolution,
  inspectSolutionInput,
  inspectTechnicalSolution,
  applyExtractedUserSolution,
  TechnicalSolutionPolicyError,
} from "../domain/technical-solution-policy";
import { getUserChapter, applyExtractedUserChapters } from "../domain/chapter-policy";
import { chapterReviewDecision } from "../domain/solution-findings";
import { reviewChapterState } from "./chapter-review";
import { mapWithConcurrency } from "./concurrency";
import { solutionDeadline } from "./solution-retry";
import { isSourceAbbreviation } from "../domain/abbreviation";
import { isSourceTechnicalTerm } from "../domain/technical-terms";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { checkDocumentLogic } from "./services/document-logic/service";
import { chapterTables, sectionEvidence, reviewBatches, tableContext, TableCoverageError } from "../domain/table-evidence";
import { sectionWithTables } from "../domain/disclosure-tables";
import { hasSummaryPoints } from "../domain/optimized-text-format";
import { hasMeaningfulChapterOptimization, hasMeaningfulOptimization, optimizationNotNeeded } from "../domain/optimization-value";

function contentFor(
  state: DisclosureState,
  result: ModelResult,
  section: SectionKey,
) {
  return (
    result.patches.find((patch) => patch.section === section)?.content ||
    state.sections[section]
  );
}

function replacePatch(
  result: ModelResult,
  section: SectionKey,
  content: string,
  reason: string,
  details?: Pick<ModelResult["patches"][number], "optimizationBasis" | "optimizationReviewNotes">,
) {
  const text = content.trim();
  if (!text) return;
  const index = result.patches.findIndex((patch) => patch.section === section);
  const patch = { section, content: text, reason, ...details };
  if (index >= 0) result.patches[index] = patch;
  else result.patches.push(patch);
}

function addFailure(result: ModelResult, section: SectionKey, name: string) {
  result.issues.push({
    section,
    severity: "warning",
    message: `${name}暂未完成，已保留当前文稿，可稍后重新生成或检查。`,
  });
}

function addProblemIssues(result: ModelResult, text: string) {
  const messages = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:[\d一二三四五六七八九十]+[.、．)]|[-•])\s*/, "")
        .trim(),
    )
    .filter((line) => line.length >= 6)
    .slice(0, 12);
  for (const message of messages)
    result.issues.push({
      section: "technicalSolution",
      severity: "warning",
      message: `方案问题检测：${message}`,
    });
}

export type DisclosureFeature =
  | "materials"
  | "background"
  | "benefits"
  | "protection"
  | "polish"
  | "problems"
  | "images"
  | "terms";
export type DisclosureFeatureInput = {
  state: DisclosureState;
  command: DisclosureCommand;
  result: ModelResult;
  imageAssets?: Array<{
    id: string;
    mime: "image/png" | "image/jpeg";
    base64: string;
  }>;
};

/** 每个工具只执行一个功能，正文均来自对应服务。 */
export async function runDisclosureFeature(
  feature: DisclosureFeature,
  input: DisclosureFeatureInput,
): Promise<ModelResult> {
  const next = structuredClone(input.result);
  const state = applyExtractedUserChapters(
    applyExtractedUserSolution(input.state, input.result),
    input.result,
  );
  const solution = getUserTechnicalSolution(state);
  const reviewing = input.command.action === "optimize-solution";
  if (reviewing && feature !== "images") {
    const inputCheck = inspectSolutionInput(solution);
    if (!inputCheck.ready) {
      if (feature === "polish") {
        next.reply = inputCheck.message;
        next.issues.push({ section: "technicalSolution", severity: "warning", message: inputCheck.message });
      }
      return next;
    }
  }
  if (feature === "images") {
    const imageId = input.command.action === "check-images" ? input.command.imageId : undefined;
    const images = imageId ? state.images.filter(image => image.id === imageId) : state.images;
    const started = Date.now();
    let reused = 0;
    next.imageChecks = await withImageDetectionBudget(() => mapWithConcurrency(
      images,
      figureConcurrency(),
      async (image) => {
        assertOperationActive();
        const { context, checkKey, number } = figureInput(state, image);
        const stats: NonNullable<typeof image.checkStats> = { attempts: 0, queueMs: Date.now() - started, elapsedMs: 0 };
        type Check = NonNullable<ModelResult["imageChecks"]>[number];
        const finish = async (result: Check) => {
          stats.elapsedMs = Date.now() - started;
          const check = { ...result, checkKey, checkStats: stats };
          await reportFigure({ ...image, ...check }, check.detection === "failed" || check.review?.status === "failed" ? "failed" : "done");
          return check;
        };
        const asset = input.imageAssets?.find((item) => item.id === image.id);
        const failed = (reason: string) => ({
          id: image.id, detection: "failed" as const, reason,
          review: { status: "failed" as const, summary: reason, detectedLabels: [], issues: [] },
        });
        if (!imageId && reusableFigure(image, checkKey)) {
          reused++;
          await reportFigure(image, "reused");
          return image;
        }
        if (!asset) return finish(failed("图片原文件缺失，请重新上传。"));
        await reportFigure(image, "running");
        try {
          imageSize(Buffer.from(asset.base64, "base64"));
        } catch {
          return finish(failed("图片格式或尺寸无效，请重新上传不超过 4000 万像素的 PNG 或 JPEG 图片。"));
        }
        let combined;
        try {
          combined = await detectImageProperties({
            imageUrl: "", original: asset, stats, figureNumber: number, truncated: context.truncated,
            caption: image.caption,
            technicalSolution: context.text,
          });
        } catch (error) {
          assertOperationActive();
          return finish(failed(error instanceof ImageDetectionError || error instanceof FigureInputError ? error.message : "图片检测未完成，原图已保留，请稍后重试。"));
        }
        const format = imageFormatSchema.safeParse(combined);
        const review = imageReviewSchema.safeParse(combined?.review);
        return finish({
          id: image.id,
          detection: !format.success ? "failed" as const : passesImageFormat(format.data) ? "passed" as const : "warning" as const,
          reason: format.success ? format.data.reason.slice(0, 2000) : "图片格式检测未完成，请重试。",
          imageType: format.data?.imageType,
          review: review.success ? review.data : failed("图文核验未完成，请重试。").review,
        });
      },
    ));
    if (input.command.action === "check-images") {
      const failed = next.imageChecks.filter(item => item.detection === "failed" || item.review?.status === "failed").length;
      next.reply = failed ? `有 ${failed} 张图片未完成检测，请查看对应图片的提示并重试。` : "附图检测已完成，请查看各图片的检测结果。";
      if (reused) next.reply += `其中 ${reused} 张沿用上次结果。`;
    }
    return next;
  }
  if (feature === "terms") {
    const explicit = input.command.action === "explain-terms";
    const source = explicit ? sectionWithTables(state, "technicalSolution") : solution;
    if (!source.trim()) {
      if (explicit) next.reply = "请先填写技术方案，再提取术语。";
      return next;
    }
    try {
      const output = z
        .object({
          keywords: z
            .array(z.object({ term: z.string(), explanation: z.string().optional() }))
            .max(30),
        })
        .parse(
          await generateKeywordsExplanation({
            techSolution: source,
            ...(explicit ? { includeTechnicalTerms: true } : {}),
          }),
        );
      // 已有行可能是工程师手动添加的，空白释义也保留。只为本轮新增的术语预填。
      const existing = state.keywords ?? [];
      const seen = new Set(existing.map((item) => item.term.trim().toUpperCase()));
      const added = output.keywords.flatMap(({ term, explanation }) => {
        term = term.trim();
        if (seen.has(term.toUpperCase())) return [];
        if (!isSourceAbbreviation(term, source) && !(explicit && isSourceTechnicalTerm(term, source))) return [];
        seen.add(term.toUpperCase());
        const definition = explanation?.trim() ?? "";
        return [{ term, definition: definition.length <= 3000 ? definition : "" }];
      });
      next.keywords = keywordDefinitionsSchema.parse([...existing, ...added].slice(0, 30));
      if (explicit) {
        const inserted = next.keywords.slice(existing.length);
        const missing = inserted.filter(item => !item.definition).length;
        next.reply = inserted.length
          ? `新增 ${inserted.length} 个术语，` + (missing ? `其中 ${missing} 个需补充释义。` : "已填入参考释义，请核对。")
          : "未找到新的技术术语或需要解释的英文缩写，可手动添加。";
        if (inserted.length < added.length) next.reply += "术语已达 30 个上限，其他候选未加入。";
      }
    } catch {
      assertOperationActive();
      addFailure(next, "technicalSolution", explicit ? "术语提取" : "英文缩写提取");
      if (explicit) next.reply = "术语提取未完成，已保留已有术语和释义，请稍后重试。";
    }
    return next;
  }
  if (feature === "materials") {
    try {
      const organized = await organizeDisclosureMaterials({
        state: input.state,
        instruction: input.command.message,
      });
      next.facts = organized.facts.filter((fact) =>
        input.state.sources.some(
          (source) =>
            source.id === fact.sourceId && source.text.includes(fact.quote),
        ),
      );
      next.questions = organized.questions;
      next.issues.push(...organized.issues);
      next.materialExtractionIssue =
        organized.issues.find(
          (issue) =>
            /材料/.test(issue.message) &&
            /未完成|失败|异常/.test(issue.message),
        ) || null;
      next.reply = organized.reply;
      next.technicalSolutionQuotes = organized.technicalSolutionQuotes;
      next.patches.push(
        ...organized.patches.filter(
          (patch) =>
            [
              "inventionName",
              "contactPerson",
              "applicationType",
              "technicalField",
              "techBackground",
              "beneficialEffects",
              "protectionPoints",
            ].includes(patch.section) &&
            (input.command.action !== "revise" ||
              patch.section === input.command.section),
        ),
      );
    } catch (error) {
      const message =
        error instanceof Error && error.message.startsWith("材料内容提取未完成")
          ? error.message
          : "材料内容提取未完成，原始材料已保留，请稍后重试或手动填写。";
      next.materialExtractionIssue = {
        section: "technicalField",
        severity: "warning",
        message,
      };
      next.issues.push(next.materialExtractionIssue);
      next.reply = "材料已保存，但内容提取未完成，请重试上传或手动填写。";
      console.error(
        "Disclosure material extraction failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
    return next;
  }
  const effectChapter = feature === "benefits" || feature === "protection";
  if (effectChapter) next.chapterReview ??= await reviewChapterState(state, input.command.action);
  const assessment = effectChapter && next.chapterReview
    ? chapterReviewDecision(next.chapterReview)
    : feature === "polish" || reviewing ? inspectSolutionInput(solution) : inspectTechnicalSolution(solution);
  if (
    feature !== "background" && !assessment.ready &&
    !(
      solution.trim() &&
      ["optimize-solution", "check", "check-solution"].includes(input.command.action)
    )
  ) {
    next.reply = assessment.message;
    next.issues.push({
      section: "technicalSolution",
      severity: "error",
      message: assessment.message,
    });
    return next;
  }
  const background = state.sections.techBackground;
  if (["background", "benefits", "protection"].includes(feature)) {
    const section =
      feature === "background"
        ? "techBackground"
        : feature === "benefits"
          ? "beneficialEffects"
          : "protectionPoints";
    const userDraft = state.sections[section];
    // 刚从材料提取的原稿先保存，不能在同一链中替换其逐字来源为生成稿。
    if (userDraft.trim() && !getUserChapter(input.state, section).trim())
      return next;
    const inventionName = contentFor(input.state, next, "inventionName");
    const technicalField = contentFor(input.state, next, "technicalField");
    if (feature === "background" && (!inventionName || !technicalField)) {
      next.issues.push({
        section: "technicalField",
        severity: "warning",
        message: "请补充发明名称和技术领域后再优化背景。",
      });
      return next;
    }
    try {
      const instruction =
        input.command.action === "revise"
          ? input.command.message
          : "修复上下文逻辑，改写明显的口语表达，并用已有材料补足本章的必要内容。";
      const tables = chapterTables(state, section);
      const { content, reviewedImprovement, ...details } =
        feature === "background"
          ? await generateBackground({
              inventionName,
              technicalField,
              existingProblems: userDraft,
              tables,
              userDraft,
              technicalSolution: solution,
              instruction,
            })
          : await (
              feature === "benefits"
                ? generateBeneficialEffects
                : generateProtectionPoints
            )({
              technicalBackground: background,
              tables,
              beneficialEffects: contentFor(state, next, "beneficialEffects"),
              technicalSolution: solution,
              userDraft,
              instruction,
            });
      const reviewNotes = details.optimizationReviewNotes;
      const structureImproved = section !== "techBackground" && !hasSummaryPoints(userDraft) && hasSummaryPoints(content);
      if (!userDraft.trim() || structureImproved || hasMeaningfulChapterOptimization(userDraft, content, reviewedImprovement)) {
        replacePatch(next, section, content, "依据用户原稿及核心方案优化，补充内容须由用户确认", details);
        next.reply = "已提供章节优化建议，请核对后采用。AI 优化内容仅供参考。";
      } else if (reviewNotes?.length) {
        next.issues.push({ section, severity: "warning", message: reviewNotes[0].reason });
        next.reply = "本次复核发现仍需完善的内容。";
      } else {
        next.reply = optimizationNotNeeded;
      }
    } catch (error) {
      next.issues.push({
        section,
        severity: "warning",
        message: (error as Error).message || "章节优化未完成，已保留用户原稿。",
      });
      next.reply = "章节优化未完成，已保留用户原稿，请核对核心方案后重试。";
    }
  } else if (feature === "polish") {
    try {
      const blocks = state.solutionBlocks;
      const block = input.command.blockId
        ? blocks?.find((item) => item.id === input.command.blockId)
        : undefined;
      if (input.command.blockId && !block)
        throw new Error("方案分栏已变化，请重试");
      const currentBlocks = blocks?.length
        ? blocks
        : [
            {
              id: "solution",
              content: state.sections.technicalSolution || solution,
            },
          ];
      const tableData = tableContext(sectionEvidence(state, ["technicalSolution"]));
      const deadline = solutionDeadline();
      const blockResults = await mapWithConcurrency(
        currentBlocks,
        2,
        async (item, index) => {
          if ((block && item.id !== block.id) || !inspectSolutionInput(item.content).ready) {
            return { block: item, failed: false };
          }
          try {
            const content = await optimizeProposalText({
              text: item.content,
              tableData,
              optimizationType: "standard",
              previousText: currentBlocks.slice(0, index).findLast(({ content }) => content.trim())?.content.slice(-1600),
              followingText: currentBlocks.slice(index + 1).find(({ content }) => content.trim())?.content.slice(0, 1600),
            }, deadline);
            return { block: hasMeaningfulOptimization(item.content, content) ? { ...item, content } : item, failed: false };
          } catch (error) {
            assertOperationActive();
            recordProcessError("disclosure.solution_polish", error);
            return { block: item, failed: true, reason: error instanceof TechnicalSolutionPolicyError ? error.message : detectionFailureReason(error) };
          }
        },
      );
      const optimizedBlocks = blockResults.map(({ block }) => block);
      for (let index = 0; index < blockResults.length; index++) {
        if (blockResults[index].failed)
          next.issues.push({ section: "technicalSolution", severity: "warning", message: `${currentBlocks.length > 1 ? "描述 " + (index + 1) + " 的" : ""}语言优化未完成，${blockResults[index].reason}。原文已保留。` });
      }
      if (
        !optimizedBlocks.some(
          (item, index) => item.content !== currentBlocks[index].content,
        )
      ) {
        next.reply = next.issues.length
          ? "本次语言优化未完成，原文已保留。"
          : optimizationNotNeeded;
        return next;
      }
      replacePatch(
        next,
        "technicalSolution",
        optimizedBlocks.map((item) => item.content).join("\n"),
        "语言、格式及上下文衔接优化",
      );
      next.patches.find(
        (patch) => patch.section === "technicalSolution",
      )!.solutionBlocks = optimizedBlocks;
      next.reply = "已整理原文表述和上下文衔接，请审阅后采用。";
    } catch (error) {
      assertOperationActive();
      if (error instanceof TableCoverageError)
        next.issues.push({section:"technicalSolution",severity:"warning",message:"语言优化未完成。" + error.message});
      else addFailure(next, "technicalSolution", "语言和格式优化工具");
      next.reply =
        "本次语言和格式优化暂未通过，用户原文已保留，没有自动补写或修改核心方案。";
    }
  } else if (feature === "problems") {
    try {
      if (input.command.action === "check" && state.writingStep === 4) {
        const fields = ["techBackground", "technicalSolution", "beneficialEffects", "protectionPoints"] as const;
        const packets = reviewBatches(state, [...fields]);
        const reviews = await mapWithConcurrency(packets, 2, packet => {
          const sections = { ...state.sections };
          for (const section of fields) {
            const data = packet[section];
            if (data) sections[section] = [sections[section], data].join("\n");
          }
          return checkDocumentLogic(sections);
        });
        const issues = [...new Map(reviews.flat().map(item => [item.message, item])).values()].slice(0, 30);
        next.issues.push(...issues);
        next.reply = issues.length ? "章节逻辑核查完成，请查看提示。" : "章节逻辑核查完成，未发现明确的章节冲突。";
        return next;
      }
      const packets = reviewBatches(state, ["technicalSolution"]);
      const body = state.sections.technicalSolution || solution;
      const deadline = reviewing ? solutionDeadline() : undefined;
      const reviews = await mapWithConcurrency(packets, 2, async ({ technicalSolution }, index) => {
        try {
          return await analyzeDisclosureProblems({
            technicalSolution: technicalSolution ? [body, technicalSolution].join("\n") : body,
          }, deadline === undefined ? undefined : { deadline, assessCompleteness: index === 0 });
        } catch (error) {
          assertOperationActive();
          if (packets.length === 1) throw error;
          next.issues.push({section:"technicalSolution",severity:"warning",
            message:`问题检测工具暂未完成：附表第 ${index+1} / ${packets.length} 批未完成核查，请重试。`});
          return undefined;
        }
      });
      const requirements = new Map<string, NonNullable<ModelResult["figureRequirements"]>[number]>();
      for (const review of reviews) {
        if (!review) continue;
        addProblemIssues(next, review.text);
        for (const entry of review.figureRequirements || []) requirements.set(entry.type, entry);
      }
      next.issues = [...new Map(next.issues.map(item => [item.message,item])).values()];
      if (reviews.some(review => review?.figureRequirements)) next.figureRequirements = [...requirements.values()];
      if (reviews.some(review => !review)) {
        next.reply = input.command.action === "optimize-solution"
          ? "部分附表未完成核查，未更新上次检测结果。"
          : "部分附表未完成核查，已保留成功批次的检测结果。";
        next.issues = next.issues.slice(0,40);
        return next;
      }
      // 每个附表批次都含完整正文，首批一并评估全文。各批均成功后才提交评估。
      if (reviewing) next.solutionCompleteness = reviews[0]?.completeness;
      if (input.command.action === "check" || input.command.action === "check-solution")
        next.reply = "本轮检查已完成，请复核检查结果；用户技术方案未修改。";
    } catch (error) {
      assertOperationActive();
      if (error instanceof TableCoverageError) {
        next.issues.push({ section:"technicalSolution", severity:"warning", message:"问题检测工具暂未完成：" + error.message });
        next.reply = error.message;
        return next;
      }
      recordProcessError('disclosure.solution_detection',error instanceof Error && error.cause ? error.cause:error);
      if (input.command.action === "check" && state.writingStep === 4) {
        next.issues.push({ section: "technicalSolution", severity: "warning", message: "章节逻辑核查：本次核查未完成，请稍后重试。" });
        next.reply = "章节逻辑核查未完成。";
        return next;
      }
      next.issues.push({section:'technicalSolution',severity:'warning',message:`问题检测工具暂未完成：${detectionFailureReason(error)}。已保留当前文稿，可稍后重试。`});
    }
  }
  next.issues = next.issues.slice(0, 40);
  return next;
}

/** 兼容已有调用方；工作流通过单功能工具逐项调用 runDisclosureFeature。 */
export async function enrichDisclosureWithServices(input: {
  state: DisclosureState;
  command: DisclosureCommand;
  result: ModelResult;
  drafting: boolean;
}) {
  let result = structuredClone(input.result);
  result.patches = result.patches.filter(
    (patch) => patch.section !== "technicalSolution",
  );
  const features: DisclosureFeature[] = input.drafting
    ? ["background", "benefits", "protection", "problems"]
    : input.command.action === "revise" &&
        input.command.section === "technicalSolution"
      ? ["polish", "problems"]
      : input.command.action === "check"
        ? ["problems"]
        : [];
  for (const feature of features)
    result = await runDisclosureFeature(feature, {
      state: input.state,
      command: input.command,
      result,
    });
  return result;
}
