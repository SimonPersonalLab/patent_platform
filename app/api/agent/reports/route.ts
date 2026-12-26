import { z } from "zod";
import { searchFormulaWorkflowOutputSchema } from "@/modules/patent-search/contracts/search-formula";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  createConversation, getConversation,
  titleFromMessage,
} from "@/modules/conversations/server/service";
import { legacyReportTask } from "@/modules/report/server/legacy-workspace";
import { startReportWorkflow } from "@/modules/report/server/runtime";
import {
  createReportTask,
  getReportTask, getReportTaskByConversation, loadReportWorkspace, reuseReportConversation,
} from "@/modules/report/server/task-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const conversationId = new URL(request.url).searchParams.get(
    "conversationId",
  );
  if (!conversationId || !z.string().uuid().safeParse(conversationId).success)
    return Response.json({ error: "对话编号不正确" }, { status: 400 });
  const resourceId = await getAnonymousResourceId();
  const polling = request.headers.has("x-report-poll");
  const taskId = polling && request.headers.get("x-report-task");
  if (taskId && !z.string().uuid().safeParse(taskId).success)
    return Response.json({ error: "任务编号不正确" }, { status: 400 });
  const task = taskId ? await getReportTask(resourceId, taskId) : await getReportTaskByConversation(resourceId, conversationId);
  const withHistory = !polling || (request.headers.has("x-report-history") && task?.status !== "active");
  const conversation = withHistory && await getConversation(resourceId, conversationId);
  const legacy = conversation ? legacyReportTask(conversation) : null;
  const report = task ?? legacy;
  if (!report || report.conversationId !== conversationId)
    return Response.json({ error: "报告任务不存在或已过期" }, { status: 404 });
  const workspace = withHistory ? await loadReportWorkspace(resourceId, report) : undefined;
  if (workspace && legacy) {
    if (report !== legacy) workspace.tasks.push(legacy);
    if (legacy.state?.strategy) workspace.roles.formula ??= legacy.id;
    if (legacy.state?.searchResult) workspace.roles.search ??= legacy.id;
    if (workspace.draft?.report.sourceId === legacy.id) workspace.roles.materials = legacy.id;
  }
  return Response.json({ report, workspace });
}

export async function POST(request: Request) {
  try {
    const { conversationId: requested, ...body } = await request.json();
    const conversationId = z.string().uuid().optional().parse(requested);
    const resourceId = await getAnonymousResourceId();
    const existing = conversationId ? await reuseReportConversation(resourceId, conversationId) : null;
    if (conversationId && !existing) return Response.json({ error: "历史记录不存在或已过期" }, { status: 404 });
    if (body?.manualSearch || body?.keywordInput !== undefined) {
      const { patentSearchStrategySchema } = await import("@/modules/patent-search/contracts/agent");
      let search;
      let technicalSolution = "";
      if (body.keywordInput !== undefined) {
        if (body.manualSearch) return Response.json({ error: "请选择一种输入方式" }, { status: 400 });
        const { keywordInputSchema } = await import("@/modules/report/domain/keyword-input");
        const parsed = keywordInputSchema.safeParse(body.keywordInput);
        if (!parsed.success) return Response.json({ error: parsed.error.issues[0].message }, { status: 400 });
        const { prepareKeywordSearch } = await import("@/modules/report/server/keyword-search");
        search = await prepareKeywordSearch(parsed.data, request.signal);
        request.signal.throwIfAborted();
      } else {
        search = { manualSearch: patentSearchStrategySchema.parse(body.manualSearch) };
        // 修改检索式或增加筛选条件会新建检索任务，保留原方案供选篇、刷新和历史恢复使用。
        technicalSolution = z.string().trim().max(120000).optional().parse(body.technicalSolution) ?? "";
      }
      // 比对阶段沿用同会话中提取的技术特征。语义查询文本可另行修改，不覆盖报告原方案。
      const sourceId = z.string().uuid().optional().parse(body.sourceTaskId);
      const source = sourceId && existing ? await getReportTask(resourceId, sourceId) : null;
      const original = source && source.conversationId === existing?.id &&
        source.state?.disclosure?.technicalSolution.trim() === technicalSolution ? source.state : undefined;
      let initialRetrievalPlan;
      if (original?.retrievalPlan?.mode === "feature-semantic" && body.featurePlan) {
        const { confirmFeatureSearchPlan } = await import("@/modules/report/server/feature-search-plan");
        initialRetrievalPlan = confirmFeatureSearchPlan(body.featurePlan, original.disclosure);
      }
      const conversation = existing ?? await createConversation(resourceId, "report", titleFromMessage(search.manualSearch.topic));
      const task = await createReportTask(resourceId, conversation.id);
      // 直接检索可以先查阅原文。只有用户提交选篇时才需要待比对方案。
      const report = await startReportWorkflow({
        task, resourceId, ...search, initialRetrievalPlan,
        disclosure: initialRetrievalPlan && original ? { ...original.disclosure,
          keyTechnicalFeatures: initialRetrievalPlan.features.map(feature => feature.text) } : {
          inventionName: "", technicalField: "", technicalProblem: "", backgroundTechnology: "",
          technicalSolution, beneficialEffects: "", keyTechnicalFeatures: [],
          searchKeywords: [], ipcSuggestions: [], sourceTextLength: technicalSolution.length,
        },
      });
      return Response.json({ conversation, report }, { status: 201 });
    }
    const prepared = searchFormulaWorkflowOutputSchema.parse(body);
    const disclosure = prepared.disclosure;
    if (
      [disclosure.technicalSolution, ...disclosure.keyTechnicalFeatures]
        .join("")
        .trim().length < 20
    ) {
      return Response.json(
        { error: "交底书缺少足够的技术方案或关键技术特征，无法进行文献比对" },
        { status: 422 },
      );
    }
    const title = titleFromMessage(disclosure.inventionName || "专利检索报告");
    const conversation = existing ?? await createConversation(resourceId, "report", title);
    const task = await createReportTask(resourceId, conversation.id);
    const report = await startReportWorkflow({
      task,
      resourceId,
      disclosure,
      initialStrategy: prepared.strategy,
      initialRetrievalPlan: prepared.retrievalPlan,
    });
    return Response.json({ conversation, report }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      if (error instanceof z.ZodError)
        console.warn("Create report validation failed", error.issues.map(issue => ({ path: issue.path, code: issue.code })));
      return Response.json(
        { error: "交底书或模型返回的数据格式不正确" },
        { status: 400 },
      );
    }
    console.error("Create report task failed", error);
    return Response.json(
      { error: "创建专利检索报告任务失败" },
      { status: 500 },
    );
  }
}
