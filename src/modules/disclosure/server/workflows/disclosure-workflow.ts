import { createStep, createWorkflow } from "@mastra/core/workflows";
import { traceStage } from "@/infrastructure/observability/process-trace";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { detectionFailureReason } from "../../domain/detection-failure";
import { z } from "zod";
import { noopObserve } from "@mastra/core/tools";
import { planDisclosureTools } from "../agents/disclosure-agent";
import { stateSchema, modelResultSchema } from "../../contracts";
import {
  disclosureFeatureTools,
  disclosureToolInputSchema,
  validateUserSolutionTool,
  applyDisclosureResultTool,
} from "../tools/disclosure-tools";

const inputSchema = disclosureToolInputSchema.pick({
  state: true,
  command: true,
  imageAssets: true,
});
const plannedSchema = inputSchema.extend({
  plan: z.object({
    requiresSolution: z.boolean(),
    tools: z.array(
      z.enum([
        "organizeDisclosureMaterialsTool",
        "generateDisclosureBackgroundTool",
        "generateDisclosureBenefitsTool",
        "generateDisclosureProtectionTool",
        "polishDisclosureSolutionTool",
        "detectDisclosureProblemsTool",
        "checkDisclosureImagesTool",
        "explainDisclosureTermsTool",
      ]),
    ),
  }),
});
const generatedSchema = inputSchema.extend({ result: modelResultSchema });

const plan = createStep({
  id: "plan-disclosure-tools",
  inputSchema,
  outputSchema: plannedSchema,
  execute: async ({ inputData }) => ({
    ...inputData,
    plan: planDisclosureTools(inputData.command),
  }),
});

const executeTools = createStep({
  id: "execute-disclosure-tools",
  inputSchema: plannedSchema,
  outputSchema: generatedSchema,
  execute: async ({ inputData, mastra, requestContext, abortSignal }) => {
    const { state, command, plan } = inputData;
    let result = modelResultSchema.parse({
      reply: "",
      facts: state.facts,
      questions: state.questions,
      issues: [],
      patches: [],
    });
    const context = {
      mastra,
      requestContext,
      abortSignal,
      observe: noopObserve,
    };
    const validateSolution = async () => {
      const validation = await validateUserSolutionTool.execute!(
        disclosureToolInputSchema.parse({ state, command, result }),
        context,
      );
      if (!validation || !("ready" in validation))
        throw new Error("技术方案校验工具未返回有效结果");
      result = modelResultSchema.parse(validation.result);
      return validation.ready;
    };
    if (
      plan.requiresSolution &&
      plan.tools[0] !== "organizeDisclosureMaterialsTool" &&
      !(await validateSolution())
    )
      return { state, command, result };
    const independentTools = new Set([
      "polishDisclosureSolutionTool",
      "detectDisclosureProblemsTool",
      "checkDisclosureImagesTool",
      "explainDisclosureTermsTool",
    ]);
    for (let index = 0; index < plan.tools.length; index++) {
      const name = plan.tools[index];
      if (independentTools.has(name)) {
        // 文字优化和检测都读取已保存的原稿，各自返回结果后再合并。
        const names = [name];
        while (independentTools.has(plan.tools[index + 1]))
          names.push(plan.tools[++index]);
        const baseline = structuredClone(result);
        const checked = await Promise.all(
          names.map(async (checkName) => {
            try {
              const checked = await traceStage(`disclosure.tool.${checkName}`, () =>
                disclosureFeatureTools[checkName].execute!(
                  disclosureToolInputSchema.parse({
                    state,
                    command,
                    result: structuredClone(baseline),
                    imageAssets: inputData.imageAssets,
                  }),
                  context,
                ),
              );
              return modelResultSchema.parse(checked);
            } catch (error) {
              assertOperationActive();
              abortSignal?.throwIfAborted();
              if (command.action !== "optimize-solution" ||
                (checkName !== "polishDisclosureSolutionTool" && checkName !== "detectDisclosureProblemsTool")) throw error;
              // 单个工具返回的结构异常也只能影响本项，不丢弃并行完成的另一项。
              const failed = structuredClone(baseline);
              const label = checkName === "polishDisclosureSolutionTool" ? "语言优化未完成" : "问题检测工具暂未完成";
              failed.reply = `${label}，${detectionFailureReason(error)}。原文已保留。`;
              failed.issues.push({ section: "technicalSolution", severity: "warning", message: failed.reply });
              return failed;
            }
          }),
        );
        for (let checkIndex = 0; checkIndex < names.length; checkIndex++) {
          const check = checked[checkIndex];
          const toolName = names[checkIndex];
          // 仅合并该工具负责的字段，不能用其旧快照覆盖其他工具的结果。
          const addedIssues = check.issues.slice(baseline.issues.length);
          // 合并后有条数上限，不能让大量语言优化提示挤掉复检问题或失败状态。
          if (command.action === "optimize-solution" && toolName === "detectDisclosureProblemsTool")
            result.issues = result.issues.slice(0, 40 - addedIssues.length);
          result.issues.push(...addedIssues);
          if (command.action === "explain-terms" || command.action === "check-images")
            result.reply = check.reply;
          if (toolName === "polishDisclosureSolutionTool") {
            result.patches = check.patches;
            result.reply = check.reply;
          }
          if (toolName === "checkDisclosureImagesTool")
            result.imageChecks = check.imageChecks;
          if (toolName === "explainDisclosureTermsTool")
            result.keywords = check.keywords;
          if (toolName === "detectDisclosureProblemsTool") {
            if (command.action !== "optimize-solution") result.reply = check.reply;
            result.figureRequirements = check.figureRequirements;
            result.solutionCompleteness = check.solutionCompleteness;
          }
        }
        result.issues = result.issues.slice(0, 40);
        result = modelResultSchema.parse(result);
        continue;
      }
      const tool = disclosureFeatureTools[name];
      result = modelResultSchema.parse(
        await traceStage(`disclosure.tool.${name}`, () =>
          tool.execute!(
            disclosureToolInputSchema.parse({
              state,
              command,
              result,
              imageAssets: inputData.imageAssets,
            }),
            context,
          ),
        ),
      );
      if (
        name === "organizeDisclosureMaterialsTool" &&
        plan.requiresSolution &&
        !(await validateSolution())
      )
        return { state, command, result };
    }
    return { state, command, result };
  },
});

const review = createStep({
  id: "validate-disclosure-tool-results",
  inputSchema: generatedSchema,
  outputSchema: stateSchema,
  execute: async ({ inputData, mastra, requestContext, abortSignal }) =>
    stateSchema.parse(
      await applyDisclosureResultTool.execute!(inputData, {
        mastra,
        requestContext,
        abortSignal,
        observe: noopObserve,
      }),
    ),
});

/** 编排层只负责路由、调用和交接，功能实现全部位于工具及其 service。 */
export const disclosureWorkflow = createWorkflow({
  id: "patent-disclosure-workflow",
  inputSchema,
  outputSchema: stateSchema,
})
  .then(plan)
  .then(executeTools)
  .then(review)
  .commit();
