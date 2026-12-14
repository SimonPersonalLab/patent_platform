import { Mastra } from "@mastra/core/mastra";
import { qaAgent } from "../modules/qa/server/agents/qa-agent";
import { searchAgent } from "../modules/patent-search/server/agents/search-agent";
import { supervisorAgent } from "./supervisor";
import { reportAgent } from "../modules/report/server/agents/report-agent";
import { mastraStore } from "../infrastructure/database/mastra-store";
import {
  generateSearchFormulaTool,
  recommendIpcTool,
  recommendKeywordsTool,
  searchPatentsTool,
} from "../modules/patent-search/server/tools/search-tools";
import { reportTools } from "../modules/report/server/tools/report-tools";
import { reportWorkflow } from "../modules/report/server/workflows/report-workflow";
import { disclosureAgent } from "../modules/disclosure/server/agents/disclosure-agent";
import { disclosureWorkflow } from "../modules/disclosure/server/workflows/disclosure-workflow";
import { searchFormulaWorkflow } from "../modules/patent-search/server/workflows/search-formula-workflow";
import { disclosureTools } from "../modules/disclosure/server/tools/disclosure-tools";
import { searchFormulaAgent } from "../modules/patent-search/server/agents/search-formula-agent";

export const mastra = new Mastra({
  storage: mastraStore,
  agents: {
    supervisorAgent,
    qaAgent,
    searchAgent,
    reportAgent,
    disclosureAgent,
    searchFormulaAgent,
  },
  workflows: { reportWorkflow, disclosureWorkflow, searchFormulaWorkflow },
  tools: {
    recommendKeywordsTool,
    recommendIpcTool,
    generateSearchFormulaTool,
    searchPatentsTool,
    ...reportTools,
    ...disclosureTools,
  },
});
