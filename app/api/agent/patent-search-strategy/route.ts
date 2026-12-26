import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { z } from "zod";
import {
  withProcessTrace,
  traceStage,
  recordProcessError,
} from "@/infrastructure/observability/process-trace";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { mastra } from "@/bootstrap/mastra";
import {
  DisclosureParseInputError,
  parseDisclosureFile,
  parseDisclosureText,
} from "@/modules/disclosure/server/services/disclosure-parse/service";
import {
  searchFormulaWorkflowInputSchema,
  searchFormulaWorkflowOutputSchema,
} from "@/modules/patent-search/contracts/search-formula";
import { withPreparationBudget, reportPreparationTimeoutMs } from "@/modules/patent-search/server/preparation-budget";
import { withPreparationCheckpointScope } from "@/infrastructure/ai/preparation-checkpoint";
import { parsedDisclosureSchema } from "@/modules/disclosure/contracts/parsed";

export const runtime = "nodejs";
export const maxDuration = 3600;
export const dynamic = "force-dynamic";

function keywordFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const item = error as { name?: string; message?: string; cause?: unknown };
  return (
    item.name === "DisclosureKeywordsMissingError" ||
    Boolean(
      item.message?.includes(
        "未从交底书标题、核心技术方案或技术保护点中提取到有效关键词",
      ),
    )
  );
}

async function handleCancellablePost(request: Request) {
  return withProcessTrace("patent-search-strategy", () =>
    withPreparationBudget(() => handlePost(request), request.headers.get("x-report-mode") === "feature-semantic" ? reportPreparationTimeoutMs() : undefined),
  );
}

async function handlePost(request: Request) {
  let input: z.infer<typeof searchFormulaWorkflowInputSchema>;
  let featureMode = false;
  let featureOnly = false;
  let solutionOnly = false;
  try {
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await traceStage("upload.read_form", () =>
        request.formData(),
      );
      featureMode = form.get("reportMode") === "feature-semantic";
      featureOnly = form.get("featureOnly") === "true";
      solutionOnly = featureMode && form.get("solutionOnly") === "true";
      const file = form.get("file");
      const rawText = form.get("text");
      if (rawText !== null && typeof rawText !== "string")
        return Response.json({ error: "技术方案文本格式不正确" }, { status: 400 });
      const text = typeof rawText === "string" ? rawText.trim() : "";
      if (file instanceof File && text)
        return Response.json({ error: "请选择上传文件或输入文本其中一种方式" }, { status: 400 });
      if (rawText !== null && (text.length < 20 || text.length > 120000))
        return Response.json({ error: "请输入 20 至 120000 字的技术方案文本" }, { status: 400 });
      if (!(file instanceof File) && !text)
        return Response.json(
          { error: "请上传专利交底书文件或输入技术方案文本" },
          { status: 400 },
        );
      const resourceId = await getAnonymousResourceId();
      input = searchFormulaWorkflowInputSchema.parse({
        disclosure: text ? await traceStage("strategy.parse_disclosure_text", () =>
          parseDisclosureText(text, { extractKeywords: false, purpose: "search", minimumTextLength: 20, cacheScope: resourceId }),
        ) : await traceStage(
          "strategy.parse_disclosure_file",
          async () =>
            parseDisclosureFile({
              fileName: (file as File).name,
              buffer: Buffer.from(await (file as File).arrayBuffer()),
              extractKeywords: false,
              purpose: "search",
              cacheScope: resourceId,
            }),
        ),
        template: form.get("template") || "ipc-keywords",
      });
    } else {
      const body = await request.json();
      if (body?.action === "generate-formula-feature-queries" || body?.action === "search-formula-features") {
        const disclosure = parsedDisclosureSchema.parse(body.disclosure);
        const { generateFeatureSearchPlan, confirmFeatureSearchPlan } = await import("@/modules/report/server/feature-search-plan");
        try {
          if (body.action === "generate-formula-feature-queries") {
            const featureId = z.string().trim().min(1).max(100).optional().parse(body.featureId);
            const retrievalPlan = await traceStage("formula.generate_feature_queries", () =>
              generateFeatureSearchPlan(disclosure, { ...body.retrievalPlan, queryScope: "L1" }, undefined, undefined, featureId),
            );
            return Response.json({ retrievalPlan });
          }
          const retrievalPlan = confirmFeatureSearchPlan({ ...body.retrievalPlan, queryScope: "L1" }, disclosure);
          const cursor = z.string().max(512).optional().parse(body.cursor);
          let routeIds: string[] | undefined;
          if (body.routeIds !== undefined) {
            const allowed = new Set(retrievalPlan.routes.map(route => route.id));
            const selection = z.array(z.string().refine(id => !!id.trim() && allowed.has(id))).min(1).safeParse(body.routeIds);
            if (!selection.success)
              return Response.json({ error: "请从当前检索计划中选择有效的检索路线。" }, { status: 422 });
            routeIds = [...new Set(selection.data)];
          }
          if (body.unified === true) {
            const { featureStrategy } = await import("@/modules/report/domain/result-sources");
            const { formulaPage } = await import("@/modules/patent-search/server/search/workspace-search");
            const strategy = (saved?: { counts?: Record<string, unknown> }) => featureStrategy(retrievalPlan,
              body.connector === "AND" ? "AND" : "OR", saved?.counts?.solution ? disclosure.technicalSolution : undefined);
            return Response.json(await traceStage("formula.retrieve_features", () => formulaPage(strategy, body)));
          }
          const { searchKeywordFeaturePage } = await import("@/modules/report/server/keyword-feature-retriever");
          const result = await traceStage("formula.retrieve_features", () =>
            searchKeywordFeaturePage(retrievalPlan, cursor, { routeIds }),
          );
          return Response.json({ items: result.items, total: result.total, nextCursor: result.nextCursor, warnings: result.retrieval?.warnings || [] });
        } catch (error) {
          recordProcessError("formula.feature_search", error);
          if (error instanceof Error && ["OpenSearchUnavailableError", "OpenSearchError"].includes(error.name))
            return Response.json({ error: "专利索引暂不可用，请检查 OpenSearch 服务后重试。" }, { status: 502 });
          return Response.json({ error: error instanceof Error ? error.message : "逐特征检索处理失败，请重试。" }, { status: 422 });
        }
      }
      if (body?.action === "generate-feature-queries") {
        const { getReportTask, savePendingFeaturePlan } = await import("@/modules/report/server/task-service");
        const { generateFeatureSearchPlan } = await import("@/modules/report/server/feature-search-plan");
        const reportId = z.string().uuid().parse(body.reportId);
        const resourceId = await getAnonymousResourceId();
        const task = await getReportTask(resourceId, reportId);
        if (!task) return Response.json({ error: "报告不存在、已过期或当前会话无权访问，请重新打开报告。", code: "REPORT_NOT_FOUND" }, { status: 404 });
        if (task.status !== "awaiting_approval" || task.pendingApproval?.kind !== "strategy")
          return Response.json({ error: "报告当前已不在检索条件准备阶段，请刷新报告查看最新进度。", code: "REPORT_STATE_CHANGED", report: task }, { status: 409 });
        const { featureQueryContext } = await import("@/modules/report/server/feature-query-context");
        const context = featureQueryContext(task);
        if (!context) return Response.json({ error: "报告保存的交底书或特征状态不完整，请重新提取交底书。", code: "REPORT_CONTEXT_INVALID" }, { status: 422 });
        try {
          const featureId = z.string().trim().min(1).max(100).optional().parse(body.featureId);
          const plan = await traceStage("report.generate_feature_queries", () => generateFeatureSearchPlan(context.disclosure, { ...body.retrievalPlan, queryScope: "L1" }, undefined, undefined, featureId));
          if (!await savePendingFeaturePlan(resourceId, task, plan, context))
            return Response.json({ error: "生成期间报告状态已发生变化，请刷新后重试。", code: "REPORT_CONCURRENT_CHANGE" }, { status: 409 });
          return Response.json({ retrievalPlan: plan });
        } catch (error) {
          recordProcessError("strategy.generate_feature_queries", error);
          return Response.json({ error: error instanceof Error ? error.message : "检索条件生成失败，请重试。" }, { status: 422 });
        }
      }
      input = searchFormulaWorkflowInputSchema.parse(body);
    }
  } catch (error) {
    recordProcessError("strategy.parse_request", error);
    if (error instanceof DisclosureParseInputError)
      return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError) {
      console.warn("Invalid patent search strategy input", error.issues);
      return Response.json({ error: "检索策略参数不正确" }, { status: 400 });
    }
    if (error instanceof SyntaxError)
      return Response.json({ error: "检索策略参数不正确" }, { status: 400 });
    return Response.json(
      { error: "材料解析服务暂不可用，已完成的解析会短暂保留，请重试。" },
      { status: 502 },
    );
  }
  try {
    if (!input.disclosure.technicalSolution.trim())
      return Response.json(
        {
          error:
            input.disclosure.parseWarnings?.join(" ") ||
            "未识别到核心技术方案，请核查材料或补充方案后重试。",
          disclosure: input.disclosure,
        },
        { status: 422 },
      );
    // 用户直接切到报告材料页时只提取方案，不生成检索式或创建任务。
    if (solutionOnly) return Response.json({ technicalSolution: input.disclosure.technicalSolution.trim() });
    if (featureMode) {
      const { prepareFeatureSearchPlan, prepareFeatureExtractionPlan } = await import("@/modules/report/server/feature-search-plan");
      const { summarizeSearchTopic, resolveSearchTopic } = await import("@/modules/report/server/feature-search-topic");
      const [plan, summary] = await Promise.all([
        traceStage("report.prepare_feature_search", () => featureOnly ? prepareFeatureExtractionPlan(input.disclosure) : prepareFeatureSearchPlan(input.disclosure)),
        featureOnly ? undefined : traceStage("report.summarize_topic", () => summarizeSearchTopic(input.disclosure)),
      ]);
      const keywords = [...new Set(plan.routes.flatMap(route => route.keywords))].slice(0, 15);
      return Response.json(searchFormulaWorkflowOutputSchema.parse({
        ...input, retrievalPlan: plan, generatedFormula: plan.routes.find(route => route.formula)?.formula || "",
        strategy: {
          topic: featureOnly ? undefined : resolveSearchTopic(summary, input.disclosure, keywords),
          keywords, ipcCodes: [...new Set(plan.routes.flatMap(route => route.ipcCodes))].slice(0, 10),
          keywordGroups: keywords.map(word => ({ keywords: [word], operator: "AND" })),
          rationale: "按一级特征关键词执行全文AND检索，向量就绪后补充召回；程序按命中特征数量排序并初判X/Y/A，模型核查全文、技术关系及分类规则后确认。",
          warnings: input.disclosure.parseWarnings,
        },
      }));
    }
    const run = await mastra.getWorkflow("searchFormulaWorkflow").createRun({
      resourceId: await getAnonymousResourceId(),
    });
    const result = await traceStage("strategy.workflow", () =>
      run.start({ inputData: input }),
    );
    if (result.status !== "success") {
      const failures = [
        "error" in result ? result.error : undefined,
        ...Object.values(result.steps || {}).map((step) =>
          "error" in step ? step.error : undefined,
        ),
      ];
      console.error("Patent search strategy step failed", failures);
      const keywordError = failures
        .flatMap((error) => [error, (error as { cause?: unknown })?.cause])
        .find(
          (error) =>
            (error as { name?: string })?.name ===
            "DisclosureKeywordsExtractionError",
        ) as { message?: string } | undefined;
      if (keywordError)
        return Response.json(
          { error: keywordError.message || "关键词提取未完成，请重试。" },
          { status: 503 },
        );
      if (
        failures.some(
          (error) =>
            keywordFailure(error) ||
            keywordFailure((error as { cause?: unknown })?.cause),
        )
      )
        return Response.json(
          {
            error:
              "未提取到有效关键词，请检查交底书的标题、核心技术方案和技术保护点是否包含实际技术内容后重新上传",
          },
          { status: 422 },
        );
      throw new Error("智能体未能完成检索策略生成");
    }
    return Response.json(
      await traceStage("strategy.validate_response", async () =>
        searchFormulaWorkflowOutputSchema.parse(result.result),
      ),
    );
  } catch (error) {
    recordProcessError("strategy.request", error);
    console.error("Patent search strategy workflow failed", error);
    return Response.json(
      { error: featureMode && error instanceof Error ? `逐特征检索准备失败：${error.message}` : "智能体生成检索策略失败，请稍后重试" },
      { status: 500 },
    );
  }
}

export async function POST(...args: Parameters<typeof handleCancellablePost>) {
  const owner = await getAnonymousResourceId();
  return cancellableRequest(args[0], owner, () => withPreparationCheckpointScope(owner, () => handleCancellablePost(...args)),
    { timeoutMs: args[0].headers.get("x-report-mode") === "feature-semantic" ? reportPreparationTimeoutMs() : undefined });
}
