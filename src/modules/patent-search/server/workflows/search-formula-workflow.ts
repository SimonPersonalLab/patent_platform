import { createStep, createWorkflow } from "@mastra/core/workflows";
import { buildIpcFormula, buildPatentSearchFormula } from "@/modules/patent-search/domain/formula-builder";
import { generatePatentSearchStrategy } from "../search-strategy/service";
import {
  searchFormulaStrategySchema,
  searchFormulaWorkflowInputSchema,
  searchFormulaWorkflowOutputSchema,
} from "../../contracts/search-formula";

const formStrategy = createStep({
  id: "form-search-formula-strategy",
  inputSchema: searchFormulaWorkflowInputSchema,
  outputSchema: searchFormulaWorkflowInputSchema.extend({
    strategy: searchFormulaStrategySchema,
  }),
  execute: async ({ inputData }) => {
    const strategy = await generatePatentSearchStrategy({
      disclosure: inputData.disclosure,
      keywords: inputData.keywords,
      ipcCodes: inputData.ipcCodes,
    });
    return {
      ...inputData,
      disclosure: {
        ...inputData.disclosure,
        searchKeywords: strategy.keywords,
      },
      strategy: searchFormulaStrategySchema.parse(strategy),
    };
  },
});

const generateFormulaStep = createStep({
  id: "generate-search-formula",
  inputSchema: searchFormulaWorkflowInputSchema.extend({
    strategy: searchFormulaStrategySchema,
  }),
  outputSchema: searchFormulaWorkflowOutputSchema,
  execute: async ({ inputData }) => {
    return {
      ...inputData,
      generatedFormula: inputData.template === "ipc-only" ? buildIpcFormula(inputData.strategy.ipcCodes) : buildPatentSearchFormula(
        inputData.strategy.keywords,
        inputData.template === "ipc-keywords"
          ? inputData.strategy.ipcCodes
          : [],
        inputData.strategy.keywordGroups,
      ),
    };
  },
});

export const searchFormulaWorkflow = createWorkflow({
  id: "patent-search-formula-workflow",
  inputSchema: searchFormulaWorkflowInputSchema,
  outputSchema: searchFormulaWorkflowOutputSchema,
})
  .then(formStrategy)
  .then(generateFormulaStep)
  .commit();
