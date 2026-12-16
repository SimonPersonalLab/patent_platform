import { imageDetectionFeedback } from "./image-detection-feedback";
import { normalizeFigureName } from "./figure-names";
import { formatProblemFinding } from "./grounded-problems";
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
  // 旧版本仅存储在 issues 中；首次保存时仍保留已存在的模型检测结果。
  issues.push(...(state.problemDetection?.issues ?? state.issues.filter((issue) => issue.message.startsWith("方案问题检测："))));
  if (state.materialExtractionIssue) issues.push(state.materialExtractionIssue);
  const assessment = inspectTechnicalSolution(getUserTechnicalSolution(state));
  if (!assessment.ready)
    issues.push({
      section: "technicalSolution",
      severity: "error",
      message: assessment.message,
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
    for (const value of unsupportedPercentages(text, evidence)) {
        issues.push({
          section,
          severity: "error",
          message: `数值 ${value} 缺少用户材料依据，请删除或补充来源`,
        });
    }
  }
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
  if (state.problemDetection?.sections.technicalSolution === state.sections.technicalSolution) {
    const images = state.images;
    for (const { type, quote } of state.problemDetection.figureRequirements ?? []) {
      if (images.some(image => image.imageType === type && image.detection === "passed")) continue;
      const kind = type === "engineering" ? "工程结构图" : "流程图";
      const name = type === "engineering" ? "白底黑线的工程结构图" : "清晰的流程图";
      const details = type === "engineering" ? "标注关键部件及装配或连接关系" : "标明主要步骤、分支条件或数据流向";
      const unclassified = images.some(image => !image.imageType || image.imageType === "unknown");
      const matchingType = images.some(image => image.imageType === type);
      const gap = !images.length ? "当前未上传附图"
        : unclassified ? `已有附图中尚未确认有合格的${kind}，请完成图片检测或核对图形类型`
        : matchingType ? `已有${kind}未通过格式检测`
        : `已上传的附图缺少${kind}`;
      issues.push({
        section: "technicalSolution",
        severity: "warning",
        message: formatProblemFinding({
          type: unclassified ? "附图待核查" : matchingType ? "附图格式" : "附图缺失",
          problem: `${gap}。`,
          suggestion: `请补充或确认${name}，${details}。`,
          quote,
        }),
      });
    }
  }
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

export function applyModelResult(
  state: DisclosureState,
  result: ModelResult,
  command: DisclosureCommand,
): DisclosureState {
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
  if (result.keywords) next.keywords = result.keywords;
  if (result.imageChecks)
    next.images = next.images.map((image) => {
      const checked = result.imageChecks?.find((item) => item.id === image.id);
      return checked ? { ...image, ...checked } : image;
    });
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
  const standaloneCheck = command.action === "explain-terms" || command.action === "check-images";
  if (!standaloneCheck) next.suggestions =
    command.action === "check"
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
  if (command.action !== "check") {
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
      const unsupported = unsupportedPercentages(patch.content, sourceText);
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
  if (["check", "check-solution", "optimize-solution"].includes(command.action) && !result.issues.some((issue) => issue.message.includes("问题检测工具暂未完成"))) {
    const previous = state.problemDetection;
    next.problemDetection = {
      issues: result.issues.filter((issue) => issue.message.startsWith("方案问题检测：")).slice(0, 40),
      sections: { ...state.sections },
      figureRequirements: result.figureRequirements ??
        (previous?.sections.technicalSolution === state.sections.technicalSolution ? previous.figureRequirements : undefined),
    };
  }
  const checks = checkDisclosure(next);
  const solutionAssessment = inspectTechnicalSolution(
    getUserTechnicalSolution(next),
  );
  if (!solutionAssessment.ready)
    next.questions = [
      "请填写并保存核心技术方案：具体组成或输入、实现步骤或连接关系、输出或执行方式是什么？",
      ...next.questions,
    ]
      .filter((question, index, all) => all.indexOf(question) === index)
      .slice(0, 3);
  next.issues = [...checks, ...result.issues]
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
    text: !standaloneCheck && !solutionAssessment.ready && command.section !== "techBackground" && command.action !== "generate-background" ? solutionAssessment.message : result.reply,
  });
  return next;
}
