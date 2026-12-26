import { ipcPolicies, scopeCodes, searchModes } from "@/modules/patent-search/contracts/exploration";
import { retrievalUnits, semanticInputLimit, semanticQueryText, vectorText } from "@/modules/patent-search/domain/search-units";
import type { ReportWorkflowContext } from "../contracts";
import type { ReportSearchInfo } from "../contracts/export";
import { buildFeatureTree } from "./feature-tree";
import { reportIpcCodes, searchFormulaClassificationCodes } from "./report-keyword-formula";
import { describeSearchFilters } from "./search-conditions";

// 旧的逐特征任务只有路线和轮次。没有执行记录的候选描述不能作为检索输入。
function legacyInputs(state: ReportWorkflowContext): ReportSearchInfo["semanticInputs"] {
  const plan = state.retrievalPlan;
  if (!plan || state.manualSearch) return [];
  const completed = new Set(state.retrievalRounds?.filter(r => r.status === "completed").map(r => r.routeId));
  if (!completed.size) return [];
  const { displayIds } = buildFeatureTree(plan);
  return plan.routes.flatMap(route => {
    const text = route.semanticQuery?.trim();
    if (!text || !completed.has(route.id + ":semantic")) return [];
    const id = route.featureId;
    return [{ label: id && (displayIds.get(id) || id), text }];
  });
}

/** 以本次执行的检索条件和命中统计为准，不读取当前编辑草稿或待比对的交底书。 */
export function reportSearchInfo(state: ReportWorkflowContext, supplemental: string[]) {
  if (state.directReport) return {
    generatedFormula: "直接比对用户指定文献，未执行检索", ipcList: [],
    searchInfo: { formula: "", semanticInputs: [], scope: ["直接比对用户指定文献，未执行检索"] },
  };
  const search = state.manualSearch;
  const options = search?.exploration;
  const snapshot = state.searchResult?.exploration;
  const formula = options?.mode === "semantic" ? "" : search?.formula || state.generatedFormula || "";
  const units = search && options ? retrievalUnits(search) : [];
  const semanticUnits = options?.mode === "formula" ? [] : units.filter(unit => !unit.lexicalOnly);
  const inputs: ReportSearchInfo["semanticInputs"] = legacyInputs(state);
  let truncated = false;
  let featureCount = 0;
  // AND 的多个特征在引擎中合为一路。展示时还原各自的编号和手动修改后的描述。
  for (const unit of semanticUnits) {
    if (unit.members) {
      for (const feature of search?.formulaLabels?.features ?? []) {
        const text = vectorText(feature);
        if (text) {
          inputs.push({ label: feature.label, text });
          featureCount++;
        }
      }
    } else {
      const text = semanticQueryText(unit);
      if (!text) continue;
      if (text.length < vectorText(unit).length) truncated = true;
      if (unit.id.startsWith("unit:")) featureCount++;
      inputs.push({ label: unit.id === "manual" || unit.id === "custom" ? undefined : unit.label, text });
    }
  }
  const connector = featureCount > 1 ? search?.formulaLabels?.connector : undefined;
  const unavailable = snapshot ? !["ready", "empty"].includes(snapshot.status)
    : state.retrievalWarnings?.some(w => w.includes("本轮只按检索式匹配"));
  const semanticNote = inputs.length ? [
    unavailable ? "语义检索不可用，结果未包含语义命中" : snapshot?.partial ? "语义检索仅完成部分匹配" : "",
    options?.topK && !unavailable ? "语义候选上限 " + options.topK + " 篇" : "",
    truncated ? `长文本仅显示参与匹配的前 ${semanticInputLimit.toLocaleString("zh-CN")} 字` : "",
  ].filter(Boolean).join(" · ") : "";
  const formulaHits = formula ? snapshot?.keyword : undefined;
  const semanticHits = inputs.length && !unavailable ? snapshot?.semantic : undefined;
  const overlap = formulaHits != null && semanticHits != null && snapshot?.both != null
    ? `共同命中 ${snapshot.both} 篇，去重后共 ${formulaHits + semanticHits - (snapshot.overlap ?? snapshot.both)} 篇` : undefined;
  const ipc = options && options.ipcPolicy !== "off" ? scopeCodes(options.ipc) : [];
  const preferences = [...new Set(units.flatMap(unit => unit.preferredIpc ?? []))];
  const limits = [
    preferences.length ? "特征 IPC 优先匹配 " + preferences.join("、") : "",
    ipc.length && options ? "附加 IPC " + ipcPolicies[options.ipcPolicy] + " " + ipc.join("、") : "",
  ].filter(Boolean);
  const filters = describeSearchFilters(search);
  if (supplemental.length) filters.push("补充公开号 " + supplemental.join("、"));
  const searchInfo: ReportSearchInfo = {
    formula, formulaHits, semanticInputs: inputs, connector, semanticHits, semanticNote, overlap,
    scope: [...limits, ...filters],
  };
  const ipcCodes = options ? [...new Set([...searchFormulaClassificationCodes(formula), ...ipc])]
    : state.retrievalPlan?.mode === "feature-semantic"
    ? [...new Set(state.retrievalPlan.routes.flatMap(reportIpcCodes))]
    : searchFormulaClassificationCodes(formula);

  // Word 模板的检索信息共用一个单元格，保留旧报告的单检索式格式。
  const hits = (count?: number) => count == null ? "" : `（命中 ${count} 篇）`;
  const generatedFormula = [
    options && [options.mode === "hybrid" ? searchModes.hybrid : options.mode === "formula" ? searchModes.formula + hits(formulaHits) : "",
      semanticNote, ...limits].filter(Boolean).join(" · "),
    formula && inputs.length ? "检索式检索" + hits(formulaHits) : "",
    formula,
    inputs.length ? "语义检索" + hits(semanticHits) + (connector ? " · 特征关系 " + connector : "") : "",
    ...inputs.map(({ label, text }) => label ? label + "　" + text : text),
    overlap, ...filters,
  ].filter(Boolean).join("\n");
  return { searchInfo, generatedFormula, ipcList: ipcCodes.map(code => ({ code })) };
}
