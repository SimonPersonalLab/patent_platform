import { isSolutionFinding, requiredFigureIssues, savedSolutionIssues, solutionTableIds } from "./solution-findings";
import { imageDetectionFeedback } from "./image-detection-feedback";
import { normalizeFigureName } from "./figure-names";
import { formatProblemFinding } from "./grounded-problems";
import { chapterTables, tableClaimIssues, tablePercentages } from "./table-evidence";
import { unsupportedPercentages } from "./quantity-evidence";
import {
  MAX_DISCLOSURE_ISSUES,
  sectionKeys,
  sectionLabels,
  sectionsSchema,
  type DisclosureState,
  type ModelResult,
  type DisclosureCommand,
} from "../contracts";
import { mergeSectionImpacts, sectionImpactsFor } from "./dependencies";
import {
  getUserTechnicalSolution,
  inspectTechnicalSolution,
  isTechnicalSolutionPolish,
  applyExtractedUserSolution,
} from "./technical-solution-policy";
import {
  applyExtractedUserChapters,
  getUserChapter,
  isTableReferencePatch,
  isUserChapterSection,
} from "./chapter-policy";

export function checkDisclosure(
  state: DisclosureState,
): DisclosureState["issues"] {
  const issues: DisclosureState["issues"] = [];
  issues.push(...savedSolutionIssues(state));
  if (state.materialExtractionIssue) issues.push(state.materialExtractionIssue);
  const original = getUserTechnicalSolution(state);
  if (!original.trim())
    issues.push({
      section: "technicalSolution",
      severity: "error",
      message: inspectTechnicalSolution(original).message,
    });
  for (const section of [
    "inventionName",
    "technicalField",
    "techBackground",
    "technicalSolution",
  ] as const) {
    if (!state.sections[section].trim())
      issues.push({
        section,
        severity: "error",
        message: `请补充${sectionLabels[section]}`,
      });
  }
  const evidence = state.sources.map((s) => s.text).join("\n");
  for (const section of sectionKeys) {
    const text = state.sections[section];
    if (/待补充|待确认|待验证/.test(text))
      issues.push({
        section,
        severity: "warning",
        message: "本章节含待补充、待确认或待验证内容",
      });
    const tables = text && ["techBackground","technicalSolution","beneficialEffects","protectionPoints"].includes(section)
      ? chapterTables(state, section) : [];
    for (const message of tableClaimIssues(tables, text))
      issues.push({section, severity: "warning", message: "附表核对：" + message});
    for (const value of unsupportedPercentages(text, evidence + "\n" + tablePercentages(tables))) {
        issues.push({
          section,
          severity: "error",
          message: `数值 ${value} 缺少用户材料依据，请删除或补充来源`,
        });
    }
  }
  issues.push(...imageIssues(state));
  for (const impact of state.sectionImpacts) {
    if (impact.affectedSection === "technicalSolution") continue;
    issues.push({
      section: impact.affectedSection,
      severity: "warning",
      message: impact.reason,
    });
  }
  return issues;
}

function imageIssues(state: DisclosureState) {
  const issues: DisclosureState["issues"] = [];
  for (const [index, image] of state.images.entries()) {
    if (image.detection !== "passed")
      issues.push({
        section: "technicalSolution",
        severity: "warning",
        message: formatProblemFinding({
          type: image.detection === "warning" ? "附图格式" : "附图待核查",
          problem: `图${index + 1} ${imageDetectionFeedback(image.reason, "图片格式检查尚未完成")}`,
        }),
      });
    if (!normalizeFigureName(image.caption))
      issues.push({
        section: "technicalSolution",
        severity: "warning",
        message: formatProblemFinding({
          type: "附图说明不足",
          problem: `图${index + 1}缺少图片名称。`,
          suggestion: "请在技术方案中填写能说明图中对象或用途的名称。",
        }),
      });
    if (!image.review || image.review.status === "pending")
      issues.push({
        section: "technicalSolution",
        severity: "warning",
        message: `图${index + 1}尚未完成图文交叉检查`,
      });
    else if (image.review.status !== "passed")
      for (const message of image.review.issues.length
        ? image.review.issues
        : [image.review.summary])
        issues.push({
          section: "technicalSolution",
          severity: "warning",
          message: `图${index + 1}图文核验：${imageDetectionFeedback(message)}`,
        });
  }
  return [...issues, ...requiredFigureIssues(state)];
}

function applyImageChecks(state: DisclosureState, result: ModelResult, imageId?: string) {
  if (!result.imageChecks) return;
  state.images = state.images.map(image => {
    if (imageId && image.id !== imageId) return image;
    const checked = result.imageChecks?.find(item => item.id === image.id);
    return checked ? { ...image, ...checked } : image;
  });
}

export function applyModelResult(
  state: DisclosureState,
  result: ModelResult,
  command: DisclosureCommand,
): DisclosureState {
  // 单独操作只回写本次负责的内容，避免空的模型字段重置其他工具的结果。
  if (command.action === "explain-terms" || command.action === "check-images" ||
      (command.action === "check" && state.writingStep === 4)) {
    const next = structuredClone(state);
    if (command.action === "explain-terms") {
      if (result.keywords) next.keywords = result.keywords;
    } else if (command.action === "check-images") {
      const oldImages = new Set(imageIssues(state).map(issue => issue.message));
      applyImageChecks(next, result, command.imageId);
      next.issues = [
        ...next.issues.filter(issue => issue.section !== "technicalSolution" || !oldImages.has(issue.message)),
        ...imageIssues(next),
      ].slice(0, MAX_DISCLOSURE_ISSUES);
    } else {
      const isLogicIssue = (issue: DisclosureState["issues"][number]) => issue.message.startsWith("章节逻辑核查：");
      next.issues = [
        ...next.issues.filter(issue => !isLogicIssue(issue)),
        ...result.issues.filter(isLogicIssue),
      ].slice(0, MAX_DISCLOSURE_ISSUES);
    }
    next.messages.push({ role: "assistant", id: command.operationId, text: result.reply });
    return next;
  }

  const next = applyExtractedUserChapters(
    command.action === "message" || command.action === "draft"
      ? applyExtractedUserSolution(state, result)
      : state,
    result,
  );
  if (result.materialExtractionIssue !== undefined)
    next.materialExtractionIssue = result.materialExtractionIssue;
  if (result.backgroundProblemDetection)
    next.backgroundProblemDetection = result.backgroundProblemDetection;
  const comprehensive = command.action === "optimize-solution" && command.solutionScope !== "text";
  if (comprehensive || command.action === "draft" || command.action === "message") {
    if (result.keywords) next.keywords = result.keywords;
  }
  if (command.action === "check-solution" || comprehensive)
    applyImageChecks(next, result);
  // 逐字引文校验，模型推断不能伪装成来源事实。
  next.facts = result.facts.filter((fact) =>
    next.sources.some(
      (source) =>
        source.id === fact.sourceId && source.text.includes(fact.quote),
    ),
  );
  next.questions = result.questions.map((question) =>
    question.replace(/^\s*\d+[.、．)）]\s*/, ""),
  );
  const targetSections =
    command.action === "revise"
      ? [command.section]
      : command.action === "generate-background"
        ? ["techBackground"]
        : command.action === "generate-benefits"
          ? ["beneficialEffects", "protectionPoints"]
          : command.action === "optimize-solution"
            ? ["technicalSolution"]
            : [];
  next.suggestions =
    command.action === "check" || command.action === "check-solution"
      ? next.suggestions.filter(
          (patch) =>
            patch.section !== "technicalSolution" ||
            (inspectTechnicalSolution(getUserTechnicalSolution(next)).ready &&
              isTechnicalSolutionPolish(
                getUserTechnicalSolution(next),
                patch.content,
              )),
        )
      : targetSections.length
        ? next.suggestions.filter(
            (patch) => !targetSections.includes(patch.section),
          )
        : [];
  if (command.action !== "check" && command.action !== "check-solution") {
    const directImpacts: DisclosureState["sectionImpacts"] = [];
    const suggestedImpacts: DisclosureState["sectionImpacts"] = [];
    const reviewedSections = new Set<
      DisclosureState["sectionImpacts"][number]["affectedSection"]
    >();
    for (const patch of result.patches) {
      if (isTableReferencePatch(patch)) continue;
      if (isUserChapterSection(patch.section)) {
        if (
          patch.sourceQuotes?.length &&
          next.sections[patch.section] === patch.content &&
          getUserChapter(next, patch.section)
        )
          continue;
        if (
          !inspectTechnicalSolution(getUserTechnicalSolution(next)).ready &&
          !(patch.section === "techBackground" && next.sections.inventionName.trim() && next.sections.technicalField.trim())
        ) {
          result.issues.push({
            section: patch.section,
            severity: "warning",
            message: `请先提供${sectionLabels[patch.section]}原稿及完整核心方案，AI仅优化已有内容。`,
          });
          continue;
        }
      }
      if (patch.section === "technicalSolution") {
        const original = getUserTechnicalSolution(state);
        if (
          ((command.action === "revise" &&
            command.section === "technicalSolution") ||
            command.action === "optimize-solution") &&
          inspectTechnicalSolution(original).ready &&
          isTechnicalSolutionPolish(original, patch.content) &&
          (!patch.solutionBlocks ||
            patch.solutionBlocks.map((block) => block.content).join("\n") ===
              patch.content)
        ) {
          next.suggestions.push({
            ...patch,
            reason: "仅优化用户原文的语言和格式，采用前请核对。",
          });
        } else {
          result.issues.push({
            section: "technicalSolution",
            severity: "warning",
            message:
              "已拦截 AI 对核心技术方案的生成或改写，请由用户填写；AI 仅可优化已有原文的语言和格式。",
          });
        }
        continue;
      }
      const valid = sectionsSchema.safeParse({
        ...next.sections,
        [patch.section]: patch.content,
      });
      if (!valid.success) {
        result.issues.push({
          section: patch.section,
          severity: "warning",
          message: `本次生成的${sectionLabels[patch.section]}格式不正确，已保留原内容，请手动补充`,
        });
        continue;
      }
      const sourceText = next.sources
        .map((source) => source.text)
        .join("\n")
        .replace(/\s/g, "");
      const tables = chapterTables(next, patch.section);
      const conflict = tableClaimIssues(tables, patch.content)[0];
      if (conflict) {
        result.issues.push({ section: patch.section, severity: "warning", message: "附表核对未通过，已保留原稿。" + conflict });
        continue;
      }
      const unsupported = unsupportedPercentages(patch.content, sourceText + "\n" + tablePercentages(tables));
      if (unsupported.length) {
        // 不把无来源的提升比例写入初稿或建议。
        result.issues.push({
          section: patch.section,
          severity: "error",
          message: `本次生成包含无依据数值 ${unsupported.join("、")}，已拦截该章节修改，请补充依据或重试`,
        });
        continue;
      }
      if (command.action === "revise" && patch.section !== command.section) {
        next.suggestions.push(patch);
        suggestedImpacts.push(...sectionImpactsFor(patch.section, "suggested"));
      } else if (
        isUserChapterSection(patch.section) ||
        next.lockedSections.includes(patch.section)
      ) {
        next.suggestions.push(patch);
        suggestedImpacts.push(...sectionImpactsFor(patch.section, "suggested"));
      } else {
        // 所有内容仍须通过 sectionsSchema 校验后才能保存。
        if (
          next.sections[patch.section].trim() &&
          next.sections[patch.section] !== patch.content
        ) {
          directImpacts.push(...sectionImpactsFor(patch.section));
          reviewedSections.add(patch.section);
        }
        Object.assign(next.sections, { [patch.section]: patch.content });
        next.generatedSections = [
          ...new Set([...(next.generatedSections || []), patch.section]),
        ];
      }
    }
    next.sectionImpacts = mergeSectionImpacts(
      next.sectionImpacts.filter(
        (impact) => !reviewedSections.has(impact.affectedSection),
      ),
      [...directImpacts, ...suggestedImpacts],
    );
  }
  // 只有主动复检全部成功，才能用本次结果（含零条问题）替换上一版。
  if (command.action === "optimize-solution" && getUserTechnicalSolution(state).trim() &&
      !result.issues.some(issue => issue.message.startsWith("问题检测工具暂未完成"))) {
    next.problemDetection = {
      issues: result.issues.filter(isSolutionFinding).slice(0, 40),
      sections: { ...state.sections },
      tableIds: solutionTableIds(state),
      figureRequirements: result.figureRequirements,
    };
  }
  const checks = checkDisclosure(next);
  const solutionAssessment = inspectTechnicalSolution(
    getUserTechnicalSolution(next),
  );
  const promptForSolution = !solutionAssessment.ready &&
    command.action !== "optimize-solution" && command.action !== "check-solution" && command.action !== "check";
  if (promptForSolution)
    next.questions = [
      "请填写并保存核心技术方案：具体组成或输入、实现步骤或连接关系、输出或执行方式是什么？",
      ...next.questions,
    ]
      .filter((question, index, all) => all.indexOf(question) === index)
      .slice(0, 3);
  next.issues = [...checks, ...result.issues.filter(issue => !isSolutionFinding(issue))]
    .filter(
      (issue, index, all) =>
        all.findIndex(
          (item) =>
            item.section === issue.section && item.message === issue.message,
        ) === index,
    )
    .slice(0, MAX_DISCLOSURE_ISSUES);
  next.stage = !next.sections.technicalSolution
    ? next.questions.length
      ? "awaiting_input"
      : "collecting"
    : next.questions.length
      ? "awaiting_input"
      : next.issues.length
        ? "draft"
        : "ready";
  next.messages.push({
    role: "assistant",
    id: command.operationId,
    text: promptForSolution && command.section !== "techBackground" && command.action !== "generate-background" ? solutionAssessment.message : result.reply,
  });
  return next;
}
