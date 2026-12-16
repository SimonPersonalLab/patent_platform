import { getReportComparisonRows } from "../../domain/report-comparison-rows";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { preparationCall } from "@/modules/patent-search/server/preparation-budget";
import { modelTimeout } from "@/infrastructure/ai/runtime-config";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { applyTargetCategoryEdits, targetCategoryEditsSchema } from "../../domain/manual-target-categories";
import { requiresStructuredClassificationReview } from "@/modules/report/domain/structure-classification-policy";
import { prepareFeatureSchemeReview, readPreparedSchemeReview, schemeEvidenceFeatures } from "@/modules/report/server/branch-targets";
import { classifyAgentTargets } from "@/modules/report/server/agent-target-classification";
import { formatPatentPublicationNumber } from "../../domain/comparison-summary";
import { parseClaimTargets } from "@/modules/report/domain/claim-targets";
import { buildPatentSearchFormula } from "@/modules/patent-search/domain/formula-builder";
import { parsePatentFormula } from "@/modules/patent-search/domain/formula";
import {
  classifyDocumentsRelevance,
  compareDocumentsEvidence,
  screenCandidateDocuments,
  extractAuthorizationPoints,
  createReviewRequiredResult,
  type CandidateScreening,
} from "@/modules/report/server/services/document-relevance-classification/service";
import { getPatentComparisonMaterials } from "@/modules/patents/server/repository";
import { searchPatents } from "@/modules/patent-search/server/services/patent-search/service";
import {
  buildRetrievalPlan,
  filterScreenedCandidates,
} from "@/modules/patent-search/server/services/retrieval-plan/service";
import { generateFormula } from "@/modules/patent-search/server/services/search-formula-generation/service";
import { streamConclusion } from "@/modules/report/server/services/conclusion-generation/service";
import { parseDocumentSelection } from "../../domain/document-selection";
import { preclassifyRetrievalCandidates } from "../../domain/retrieval-preclassification";
import { retrieveManualPatents } from "../manual-search";
import { selectAutomaticPatentIds, mergeReferenceClassifications } from "../reference-selection";
import {
  buildConfirmedReportEvaluation,
  reportEvaluationConfirmationSchema,
  reportEvaluationFactsSchema,
} from "@/modules/report/domain/evaluation-confirmation";
import { buildAuthorizationBasis, buildScopedAuthorizationBasis } from "@/modules/report/domain/authorization-basis";
import { assessReportEnforceability } from "../services/enforceability-assessment/service";
import { buildReportConclusionInput } from "@/modules/report/domain/conclusion";
import { confirmFeatureSearchPlan, featurePlanFormula } from "../feature-search-plan";
import { retrieveReportFeatures, rankReportFeatureCandidates } from "../feature-search";
import { queryFeatures } from "../../domain/feature-query-scope";
import { reportIpcCodes } from "../../domain/report-keyword-formula";
import { CLASSIFICATION_RULE_VERSION } from "../../domain/classification-policy";
import { patentSearchStrategySchema, searchStrategySchema } from "../../../patent-search/contracts/agent";
import { generatePatentSearchStrategy } from "../../../patent-search/server/search-strategy/service";
import {
  classifiedReportPatentSchema,
  reportApprovalSchema,
  reportSuspendPayloadSchema,
  reportWorkflowContextSchema,
  type ReportWorkflowContext,
} from "../../contracts";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function buildFallbackFormula(keywords: string[], ipcCodes: string[]) {
  // 无法确认同义关系时，独立关键词使用 AND，不能退回全 OR。
  return buildPatentSearchFormula(keywords, ipcCodes);
}

function scoreReportRelevance(
  item: {
    title: string;
    abstract: string;
    ipcCodes: string[];
    retrievalRouteIds: string[];
  },
  plan: NonNullable<ReportWorkflowContext["retrievalPlan"]>,
  strategy: NonNullable<ReportWorkflowContext["strategy"]>,
) {
  const routeById = new Map(plan.routes.map((route) => [route.id, route]));
  const routeScore = item.retrievalRouteIds.reduce((total, routeId) => {
    const purpose = routeById.get(routeId)?.purpose;
    return (
      total +
      (purpose === "TECHNICAL_RELATION"
        ? 60
        : purpose === "CORE_FEATURE"
          ? 45
          : purpose === "TOPIC"
            ? 20
            : 10)
    );
  }, 0);
  const haystack = `${item.title}\n${item.abstract}`.toLocaleLowerCase();
  const keywordScore = strategy.keywords.reduce((total, keyword) => {
    const normalized = keyword.toLocaleLowerCase().trim();
    if (!normalized) return total;
    return (
      total +
      (item.title.toLocaleLowerCase().includes(normalized) ? 12 : 0) +
      (haystack.includes(normalized) ? 4 : 0)
    );
  }, 0);
  const ipcScore = strategy.ipcCodes.some((code) =>
    item.ipcCodes.some((ipc) =>
      ipc.replace(/\s/g, "").startsWith(code.replace(/\s/g, "")),
    ),
  )
    ? 8
    : 0;
  return routeScore + keywordScore + ipcScore;
}

async function createSearchFormula(keywords: string[], ipcCodes: string[]) {
  try {
    const { formula } = await preparationCall(
      signal => generateFormula({
        keywords,
        ipcCodes,
        outputFormat: ipcCodes.length ? "format1" : "format2",
      }, { signal }),
      modelTimeout("AI_TEXT_TIMEOUT_MS", 20_000, 300000),
    );
    if (formula.trim()) return formula.trim();
  } catch (error) {
    console.warn(
      "Report formula generation failed; using deterministic fallback:",
      error instanceof Error ? error.message : "unknown error",
    );
  }
  return buildFallbackFormula(keywords, ipcCodes);
}

function cancelled(
  inputData: ReportWorkflowContext,
  bail: (value: ReportWorkflowContext) => unknown,
) {
  return bail({ ...inputData, status: "cancelled" }) as never;
}

function passedReturnTarget(
  inputData: ReportWorkflowContext,
  stage: NonNullable<ReportWorkflowContext["returnTo"]>,
) {
  const stages = [
    "strategy",
    "document-selection",
    "classification-review",
    "evaluation-input",
    "final-report",
  ];
  return Boolean(
    inputData.returnTo &&
    stages.indexOf(inputData.returnTo) > stages.indexOf(stage),
  );
}

const prepareStrategyStep = createStep({
  id: "prepare-report-strategy",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.manualSearch || inputData.directReport) return inputData;
    if (inputData.strategy && (inputData.generatedFormula || inputData.retrievalPlan?.mode === "feature-semantic"))
      return {
        ...inputData,
        // 旧任务缺少计划时本地补齐，返回操作不重新调用模型。
        retrievalPlan: inputData.retrievalPlan || buildRetrievalPlan(inputData.disclosure, inputData.strategy),
      };
    const initialStrategy = await generatePatentSearchStrategy({
      disclosure: inputData.disclosure,
    });
    const strategy = searchStrategySchema.parse({
      topic: initialStrategy.topic,
      keywords: initialStrategy.keywords,
      ipcCodes: initialStrategy.ipcCodes,
      sortBy: "relevance",
      limit: 20,
      explanation: initialStrategy.rationale,
      warnings: initialStrategy.warnings,
    });
    const formula = buildPatentSearchFormula(
      strategy.keywords,
      strategy.ipcCodes,
      initialStrategy.keywordGroups,
    );
    return {
      ...inputData,
      strategy,
      ipcDescriptions: initialStrategy.ipcDescriptions,
      generatedFormula: formula,
      retrievalPlan: buildRetrievalPlan(inputData.disclosure, strategy),
    };
  },
});

const confirmStrategyStep = createStep({
  id: "confirm-report-strategy",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  resumeSchema: reportApprovalSchema,
  suspendSchema: reportSuspendPayloadSchema,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (passedReturnTarget(inputData, "strategy")) return inputData;
    if (!resumeData) {
      return suspend({
        reportId: inputData.reportId,
        kind: "strategy",
        title: "请确认检索策略",
        data: {
          manualSearch: inputData.manualSearch,
          strategy: inputData.strategy,
          ipcDescriptions: inputData.ipcDescriptions,
          generatedFormula: inputData.generatedFormula,
          retrievalPlan: inputData.retrievalPlan,
          disclosure: inputData.disclosure,
          targetClaimsText: inputData.targetClaimsText || "",
        },
      });
    }
    if (resumeData.decision === "cancel") return cancelled(inputData, bail);
    const data = asRecord(resumeData.data);
    if (inputData.manualSearch) {
      const manualSearch = patentSearchStrategySchema.parse(data.manualSearch);
      return { ...inputData, manualSearch, generatedFormula: manualSearch.formula || "", returnTo: undefined,
        ...(inputData.keywordPlan ? { keywordPlan: reportWorkflowContextSchema.shape.keywordPlan.unwrap().parse(data.keywordPlan) } : {}) };
    }
    if (inputData.retrievalPlan?.mode === "feature-semantic") {
      const plan = await prepareFeatureSchemeReview(confirmFeatureSearchPlan(data.retrievalPlan || inputData.retrievalPlan, inputData.disclosure));
      const strategy = searchStrategySchema.parse({ ...asRecord(data.strategy || inputData.strategy),
        keywords: [...new Set(plan.routes.flatMap(route => route.searchMode === "ipc" ? [] : route.keywords))].slice(0, 15),
        ipcCodes: [...new Set(plan.routes.flatMap(reportIpcCodes))].slice(0, 10),
        keywordGroups: undefined, limit: 10, sortBy: "relevance",
      });
      const targetClaimsText = z.string().trim().max(80_000).parse(data.targetClaimsText !== undefined ? data.targetClaimsText : inputData.targetClaimsText || "");
      const { targetClaimsText: previousClaimsText, ...stateWithoutClaims } = inputData;
      const classificationReferenceDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().parse(data.classificationReferenceDate ?? inputData.classificationReferenceDate);
      return { ...stateWithoutClaims, returnTo: undefined, retrievalPlan: plan,
        classificationReferenceDate,
        strategy, ...(targetClaimsText ? { targetClaimsText } : {}),
        disclosure: { ...inputData.disclosure, keyTechnicalFeatures: plan.features.map(feature => feature.text) },
        generatedFormula: featurePlanFormula(plan),
      };
    }
    const strategy = {
      ...searchStrategySchema.parse(data.strategy || inputData.strategy),
      // 检索报告只展示最相关的十篇候选；常规专利检索不受此限制。
      limit: 10,
    };
    const formula = data.generatedFormula !== undefined
      ? z.string().trim().min(1).max(2000).parse(data.generatedFormula)
      : await createSearchFormula(strategy.keywords, strategy.ipcCodes);
    parsePatentFormula(formula);
    const targetClaimsText = z
      .string()
      .trim()
      .max(80_000)
      .parse(data.targetClaimsText || "");
    return {
      ...inputData,
      returnTo: undefined,
      strategy,
      generatedFormula: formula,
      retrievalPlan: buildRetrievalPlan(inputData.disclosure, strategy),
      ...(targetClaimsText ? { targetClaimsText } : {}),
    };
  },
});

const searchPatentsStep = createStep({
  id: "search-report-patents",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.searchResult && inputData.retrievalRounds) return inputData;
    if (inputData.manualSearch) return retrieveManualPatents(inputData, inputData.manualSearch);
    if (inputData.retrievalPlan?.mode === "feature-semantic") return retrieveReportFeatures(inputData);
    const strategy = searchStrategySchema.parse(inputData.strategy);
    const plan =
      inputData.retrievalPlan ||
      buildRetrievalPlan(inputData.disclosure, strategy);
    const formula = z.string().trim().min(1).max(2000).parse(inputData.generatedFormula);
    const expression = parsePatentFormula(formula);
    // 只执行用户确认的表达式，不再叠加关键词、IPC 条件或多路补充召回。
    const result = await searchPatents({
      formula, sortBy: "relevance", limit: 10, offset: 0,
      ...(expression.type === "or" ? { traceFormulaGroups: true } : {}),
    });
    const items = result.items.slice(0, 10).map((item) => ({
      ...item, retrievalRouteIds: item.retrievalRouteIds?.length ? item.retrievalRouteIds : ["confirmed-formula"],
    }));
    return {
      ...inputData,
      retrievalPlan: plan,
      retrievalRounds: [{ routeId: "confirmed-formula", label: "按已确认检索式检索", status: "completed" as const, total: result.total, returned: items.length }],
      searchResult: { total: result.total, limit: 10, offset: 0, items },
    };
  },
});

const screenCandidatesStep = createStep({
  id: "screen-report-candidates",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.manualSearch || inputData.directReport) return inputData;
    if (inputData.retrievalPlan?.mode === "feature-semantic") {
      if (inputData.candidateScreening) return inputData;
      return rankReportFeatureCandidates(inputData);
    }
    if (inputData.candidateScreening) {
      const items = filterScreenedCandidates(
        inputData.searchResult?.items || [],
        inputData.candidateScreening,
      );
      return {
        ...inputData,
        candidateScreening: inputData.candidateScreening.filter(
          (item) => item.proceed,
        ),
        ...(inputData.searchResult
          ? {
              searchResult: {
                ...inputData.searchResult,
                items,
                total: items.length,
              },
            }
          : {}),
      };
    }
    const items = inputData.searchResult?.items || [];
    if (!items.length) return { ...inputData, candidateScreening: [] };
    const targetText = [
      inputData.disclosure.technicalSolution,
      ...inputData.disclosure.keyTechnicalFeatures,
    ]
      .filter(Boolean)
      .join("\n");
    const candidateScreening = await screenCandidateDocuments(
      targetText,
      items.map((item) => ({
        id: item.id,
        abstract: item.abstract,
        claims: "",
        description: "",
        drawings: "",
        availableSections: [],
      })),
      (inputData.retrievalPlan?.features || []).map((feature) => ({
        id: feature.id,
        text: feature.text,
      })),
    );
    const retainedItems = filterScreenedCandidates(items, candidateScreening);
    return {
      ...inputData,
      candidateScreening: candidateScreening.filter((item) => item.proceed),
      ...(inputData.searchResult
        ? {
            searchResult: {
              ...inputData.searchResult,
              items: retainedItems,
              total: retainedItems.length,
            },
          }
        : {}),
    };
  },
});

const selectDocumentsStep = createStep({
  // 候选集用于浏览和重新选篇，只有明确确认的文献才能进入比对。
  id: "select-report-documents",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  resumeSchema: reportApprovalSchema,
  suspendSchema: reportSuspendPayloadSchema,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (!resumeData && (!inputData.returnTo || inputData.returnTo === "document-selection")) {
      return suspend({
        reportId: inputData.reportId,
        kind: "document-selection",
        title: "请选择要纳入报告的专利",
        data: { items: inputData.searchResult?.items || [], uploadedReferences: inputData.uploadedReferences || [] },
      });
    }
    if (resumeData?.decision === "cancel") return cancelled(inputData, bail);
    const candidates = inputData.searchResult?.items || [];
    if (!resumeData) {
      // 后续步骤回退及补充分析都复用上次选篇，包括只上传了文献时的空数组。
      return { ...inputData, selectedPatentIds: inputData.selectedPatentIds ??
        selectAutomaticPatentIds(candidates, inputData.candidateScreening || []) };
    }
    const additionalPatents = reportWorkflowContextSchema.shape.additionalPatents.parse(asRecord(resumeData.data).additionalPatents) || [];
    const available = [...candidates, ...additionalPatents];
    const selection = parseDocumentSelection(resumeData.data, available, !!(inputData.manualSearch || inputData.directReport));
    const ids = new Set(selection.selectedPatentIds);
    return {
      ...inputData,
      ...((inputData.manualSearch || inputData.directReport) && selection.technicalSolution ? {
        disclosure: { ...inputData.disclosure, technicalSolution: selection.technicalSolution,
          sourceTextLength: selection.technicalSolution.length },
      } : {}),
      selectedPatentIds: available.filter(item => ids.has(item.id)).map(item => item.id),
      additionalPatents,
      uploadedReferences: selection.uploadedReferences,
      returnTo: undefined,
    };
  },
});

const classifyDocumentsStep = createStep({
  id: "classify-report-documents",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.returnTo && inputData.classifications) return inputData;
    const selected = new Set(inputData.selectedPatentIds || []);
    const databasePatents = [...(inputData.searchResult?.items || []), ...(inputData.additionalPatents || [])].filter(
      (item) => selected.has(item.id),
    );
    const uploadedPatents = (inputData.uploadedReferences || []).map(
      (reference) => ({
        id: reference.id,
        docNumber: reference.docNumber,
        kind: "UPLOADED",
        title: reference.title,
        abstract: reference.abstract,
        pubDate: reference.pubDate || "",
        applicant: "用户上传",
        ipcCodes: [],
        source: "uploaded" as const,
      }),
    );
    const patents = [...databasePatents, ...uploadedPatents];
    const targetStructure = inputData.retrievalPlan?.targetStructure;
    const availableIds = new Set(patents.map((patent) => patent.id));
    const fixedResults = new Map((inputData.previousClassifications || [])
      .filter((item) => availableIds.has(item.patent.id) &&
        ["X", "Y"].includes(item.classification.category) &&
        item.classification.ruleValidation?.version === CLASSIFICATION_RULE_VERSION && item.classification.ruleValidation.status === "PASS" &&
        (item.classification.metrics?.combinationDocumentIds || []).every((id) => availableIds.has(id)))
      .map((item) => [item.patent.id, item.classification] as const));
    const targetText = [
      inputData.disclosure.technicalSolution,
      ...inputData.disclosure.keyTechnicalFeatures,
    ]
      .filter(Boolean)
      .join("\n");
    const materials = await getPatentComparisonMaterials(
      databasePatents.map((patent) => patent.id),
    );
    const parsedClaims = inputData.targetClaimsText?.trim() ? parseClaimTargets(inputData.targetClaimsText) : undefined;
    const claimStructure = parsedClaims ? {
      sourceIds: ["CLAIM-TEXT"], sourceBlocks: [{ id: "CLAIM-TEXT", text: inputData.targetClaimsText!, locator: "用户提供的权利要求文本" }],
      features: parsedClaims.claims.map(claim => ({ id: `F-${claim.claimId}`, text: claim.text, type: "CORE" as const, sourceIds: ["CLAIM-TEXT"], attributionStatus: "UNRESOLVED" as const })),
      schemeGroups: [], memberships: [], relations: [], alternatives: [], commonKnowledge: [],
      targets: parsedClaims.claims.map(claim => ({ id: claim.claimId, kind: "CLAIM" as const, featureIds: [`F-${claim.claimId}`], relationIds: [], confirmationStatus: "UNCONFIRMED" as const })),
    } : undefined;
    const requiresSeparateTargets = requiresStructuredClassificationReview(inputData.retrievalPlan) ||
      (claimStructure?.targets.length ?? 0) > 1 || (targetStructure?.targets.length ?? 0) > 1 ||
      !!parsedClaims?.issues.length;
    const references = patents.map(patent => {
      const material = materials.get(patent.id);
      const upload = (inputData.uploadedReferences || []).find(reference => reference.id === patent.id);
      return {
        id: patent.id,
        publicationNumber: formatPatentPublicationNumber(patent),
        abstract: patent.abstract,
        pubDate: patent.pubDate,
        claims: upload?.claims || material?.claims || "",
        description: requiresSeparateTargets && upload && !upload.descriptionSectionRecognized ? "" : upload?.description || material?.description || "",
        drawings: upload?.drawings || material?.drawings || "",
        availableSections: upload?.availableSections || material?.availableSections || [],
      };
    });
    // 二级实现、原文和技术单元只作为核查上下文。
    const featureContext = targetStructure?.technicalUnitReview ? targetStructure.features.map(feature => {
      const units = targetStructure.technicalUnitReview?.units.filter(unit => unit.featureIds.includes(feature.id));
      return units?.length ? { ...feature, technicalUnits: units.map(({ id, text }) => ({ id, text })) } : feature;
    }) : targetStructure?.features || [];

    if (patents.length && requiresSeparateTargets) {
      const branchPlan = !claimStructure ? readPreparedSchemeReview(inputData.retrievalPlan) : undefined;
      const effectiveStructure = claimStructure || branchPlan?.structure || targetStructure;
      const pendingParts = branchPlan?.pendingParts || [];
      const incompleteIds = new Set(branchPlan?.scopes.filter(scope => scope.partial).map(scope => scope.targetId));
      const targets = effectiveStructure?.targets.filter(target => !incompleteIds.has(target.id)) || [];
      const evidenceOnly = !targets.length || pendingParts.length > 0 || !!parsedClaims?.issues.length;
      const reason = "逐项比对已完成。待确认方案归属后，再判断整套方案对应的文献类型。";
      let evidenceResults: Awaited<ReturnType<typeof compareDocumentsEvidence>> = [];
      if (evidenceOnly) {
        const identified = schemeEvidenceFeatures(inputData.retrievalPlan, branchPlan);
        const features = identified.length ? identified : inputData.disclosure.keyTechnicalFeatures
          .map((text, index) => ({ id: `F${index + 1}`, text, importance: "BASIC" as const, isInnovation: false }));
        const variants = branchPlan?.structure.features.slice(targetStructure?.features.length || 0) || [];
        evidenceResults = await compareDocumentsEvidence(
          targetText || inputData.targetClaimsText || features.map(feature => feature.text).join("\n"),
          references, features, variants.length ? [...featureContext, ...variants] : featureContext, reason,
        ).catch(error => {
          assertOperationActive();
          recordProcessError("report.classification.compare_unscoped_features", error);
          return patents.map(() => createReviewRequiredResult("逐项证据核查未完成，请重新核对文献。"));
        });
      }
      const outputs = effectiveStructure && targets.length
        ? await classifyAgentTargets({ ...effectiveStructure, targets }, references, branchPlan?.scopes || [])
        : [];
      return {
        ...inputData,
        classificationV2: undefined,
        agentTargetClassifications: { method: "ABC" as const, outputs, pendingParts, evidenceOnly: evidenceOnly ? true as const : undefined },
        claimParseIssues: parsedClaims?.issues,
        classifications: patents.map((patent, index) => ({
          patent,
          classification: evidenceResults[index] || createReviewRequiredResult(outputs.map(output => {
            const result = output.results.find(item => item.documentId === patent.id)?.classification;
            return `${output.label}：${result?.category || "待复核"}；${result?.conclusion || "未取得有效核对结果"}`;
          }).join("\n")),
        })),
        previousClassifications: undefined,
        excludedSearchPatents: [],
        excludedUploadedReferences: [],
      };
    }

    // 推荐组合也需按选篇重算，避免把未勾选的组合成员带入模型。
    const preliminaryClassification = inputData.retrievalPlan?.mode === "feature-semantic" && inputData.preliminaryClassification
      ? preclassifyRetrievalCandidates(inputData, databasePatents).preliminary
      : inputData.preliminaryClassification;
    const results = await classifyDocumentsRelevance(
      targetText,
      references,
      inputData.targetClaimsText,
      new Map<string, CandidateScreening>([
        ...(inputData.candidateScreening || [])
          .filter((screening) => selected.has(screening.id))
          .map((screening) => [screening.id, screening] as const),
        ...(inputData.additionalPatents || []).map(({ id }) => [id, {
          id, proceed: true, reason: "用户指定公开号", matchedFeatureIds: [] as string[],
        }] as [string, CandidateScreening]),
        ...(inputData.uploadedReferences || []).map(
          (reference) =>
            [
              reference.id,
              {
                id: reference.id,
                proceed: true,
                reason: "用户上传文献，直接进入权利要求与全文比对",
                matchedFeatureIds: [] as string[],
              },
            ] as [string, CandidateScreening],
        ),
      ]),
      inputData.retrievalPlan ? queryFeatures(inputData.retrievalPlan) :
        // 自填检索条件没有提取计划。将用户补充的完整方案作为一项有稳定编号的比对对象。
        inputData.manualSearch || inputData.directReport ? [{ id: "F1", text: inputData.disclosure.technicalSolution,
          importance: "KEY" as const, isInnovation: false }] : undefined,
      fixedResults,
      targetStructure?.relations,
      { preliminaryClassification, commonKnowledge: targetStructure?.commonKnowledge || [], featureContext },
    ).catch(() => {
      assertOperationActive();
      return patents.map((patent) => fixedResults.get(patent.id) || createReviewRequiredResult());
    });

    const analyzed = patents
      .map((patent, index) => ({
        patent,
        classification: results[index],
      }));
    const classifications = mergeReferenceClassifications(
      inputData.previousClassifications || [], analyzed, patents.map((patent) => patent.id),
    );
    const excluded = analyzed.filter((item) =>
      item.classification.category === "EXCLUDE" &&
      !classifications.some((retained) => retained.patent.id === item.patent.id),
    );
    const exclusionReason = (item: typeof excluded[number]) => ({
      id: item.patent.id, title: item.patent.title, reason: item.classification.conclusion,
    });
    return {
      ...inputData, classifications, classificationV2: undefined, agentTargetClassifications: undefined,
      previousClassifications: undefined,
      excludedUploadedReferences: excluded.filter(item => item.patent.source === "uploaded").map(exclusionReason),
      excludedSearchPatents: excluded.filter(item => item.patent.source !== "uploaded").map(exclusionReason),
    };
  },
});

const reviewClassificationsStep = createStep({
  id: "review-report-classifications",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  resumeSchema: reportApprovalSchema,
  suspendSchema: reportSuspendPayloadSchema,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (passedReturnTarget(inputData, "classification-review"))
      return inputData;
    if (!resumeData) {
      return suspend({
        reportId: inputData.reportId,
        kind: "classification-review",
        title: "X/Y/A 自动分类结果",
        data: inputData.classifications,
      });
    }
    if (resumeData.decision === "cancel") return cancelled(inputData, bail);
    const supplied = asRecord(resumeData.data).classifications;
    const classifications = supplied && !inputData.agentTargetClassifications?.evidenceOnly
      ? z.array(classifiedReportPatentSchema).parse(supplied)
      : inputData.classifications;
    const targetCategoryEdits = targetCategoryEditsSchema.parse(asRecord(resumeData.data).targetCategoryEdits || []);
    const agentTargetClassifications = applyTargetCategoryEdits(inputData.agentTargetClassifications, targetCategoryEdits);
    const changed = JSON.stringify(agentTargetClassifications) !== JSON.stringify(inputData.agentTargetClassifications) || JSON.stringify((classifications || []).filter(item => item.classification.category !== "EXCLUDE")) !== JSON.stringify((inputData.classifications || []).filter(item => item.classification.category !== "EXCLUDE"));
    return { ...inputData, returnTo: undefined, classifications, agentTargetClassifications, authorizationBasis: changed ? undefined : inputData.authorizationBasis };
  },
});

const prepareEvaluationStep = createStep({
  id: "prepare-report-evaluation",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    const [enforceabilityAssessment, authorizationBasis] = await Promise.all([
      assessReportEnforceability(inputData.returnTo === "evaluation-input" && inputData.enforceabilityAssessment?.status === "REVIEW_REQUIRED" ? { ...inputData, enforceabilityAssessment: undefined } : inputData),
      (async () => {
        const scopedBasis = buildScopedAuthorizationBasis(inputData);
        if (scopedBasis) return scopedBasis;
        if (inputData.authorizationBasis) return inputData.authorizationBasis;
        const features = inputData.retrievalPlan?.features || [];
        try {
          const mapping = features.length ? await extractAuthorizationPoints({
        technicalSolution: inputData.disclosure.technicalSolution,
        protectionPoints: inputData.disclosure.protectionPoints,
        features,
        documents: getReportComparisonRows(inputData).map(({ patent, classification }) => ({
          id: patent.id, category: classification.category, conclusion: classification.conclusion,
          featureMappings: classification.featureMappings,
        })),
      }) : undefined;
          return buildAuthorizationBasis(inputData, mapping);
        } catch { return buildAuthorizationBasis(inputData, undefined, true); }
      })(),
    ]);
    return { ...inputData, authorizationBasis, enforceabilityAssessment };
  },
});

const collectEvaluationInputStep = createStep({
  id: "collect-report-evaluation-input",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  resumeSchema: reportApprovalSchema,
  suspendSchema: reportSuspendPayloadSchema,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (
      passedReturnTarget(inputData, "evaluation-input") &&
      inputData.evaluationConfirmation
    )
      return inputData;
    if (resumeData?.decision === "cancel") return cancelled(inputData, bail);
    const enforceabilityAssessment = await assessReportEnforceability(inputData);
    const authorizationBasis = buildScopedAuthorizationBasis(inputData) ?? inputData.authorizationBasis ?? buildAuthorizationBasis(inputData);
    if (!resumeData) {
      return suspend({
        reportId: inputData.reportId,
        kind: "evaluation-input",
        title: "请确认提案评估信息",
        data: {
          classifications: inputData.classifications,
          evaluationConfirmation: inputData.evaluationConfirmation,
          evaluationDraft: inputData.evaluationDraft,
          proposalName: inputData.disclosure.inventionName,
          authorizationBasis,
          enforceabilityAssessment,
          requiredFields: [
            "proposalName",
            "isUsedOnProduct",
            "isStandardEssentialPatent",
          ],
        },
      });
    }
    const evaluationConfirmation = reportEvaluationFactsSchema.parse(
      asRecord(resumeData.data).evaluationConfirmation,
    );
    return {
      ...inputData,
      returnTo: undefined,
      evaluationConfirmation,
      evaluationDraft: { ...evaluationConfirmation },
      enforceabilityAssessment,
      authorizationBasis,
    };
  },
});

const evaluateProposalStep = createStep({
  id: "evaluate-report-proposal",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.returnTo === "final-report" && inputData.evaluation) return inputData;
    if (!inputData.evaluationConfirmation)
      throw new Error("请先确认车型应用和标准适配专利信息");
    const enforceabilityAssessment = await assessReportEnforceability(inputData);
    const authorizationBasis = buildScopedAuthorizationBasis(inputData) ?? inputData.authorizationBasis;
    return {
      ...inputData,
      authorizationBasis,
      enforceabilityAssessment,
      evaluation: buildConfirmedReportEvaluation(
        inputData.evaluationConfirmation,
        authorizationBasis,
        enforceabilityAssessment,
      ),
      reportDate: new Date().toLocaleDateString("zh-CN"),
    };
  },
});

const generateConclusionStep = createStep({
  id: "generate-report-conclusion",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  execute: async ({ inputData }) => {
    if (inputData.returnTo === "final-report" && inputData.conclusion) return inputData;
    const stream = await streamConclusion(buildReportConclusionInput(inputData));
    let conclusion = "";
    for await (const chunk of stream) conclusion += chunk;
    return { ...inputData, conclusion };
  },
});

const confirmFinalReportStep = createStep({
  id: "confirm-final-report",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
  resumeSchema: reportApprovalSchema,
  suspendSchema: reportSuspendPayloadSchema,
  execute: async ({ inputData, resumeData, suspend, bail }) => {
    if (!resumeData) {
      return suspend({
        reportId: inputData.reportId,
        kind: "final-report",
        title: "请确认最终报告内容",
        data: inputData,
      });
    }
    if (resumeData.decision === "cancel") return cancelled(inputData, bail);
    const conclusion = z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .parse(asRecord(resumeData.data).conclusion);
    reportEvaluationConfirmationSchema.parse(inputData.evaluationConfirmation);
    return {
      ...inputData,
      conclusion,
      status: "completed" as const,
    };
  },
});

export const reportWorkflow = createWorkflow({
  id: "patent-search-report-workflow",
  inputSchema: reportWorkflowContextSchema,
  outputSchema: reportWorkflowContextSchema,
})
  .then(prepareStrategyStep)
  .then(confirmStrategyStep)
  .then(searchPatentsStep)
  .then(screenCandidatesStep)
  .then(selectDocumentsStep)
  .then(classifyDocumentsStep)
  .then(reviewClassificationsStep)
  .then(prepareEvaluationStep)
  .then(collectEvaluationInputStep)
  .then(evaluateProposalStep)
  .then(generateConclusionStep)
  .then(confirmFinalReportStep)
  .commit();
