import { formulaLabelsSchema, type FormulaLabels } from "../contracts/agent";

const draftKey = "patent-search:incoming-formula";
const labelsKey = draftKey + ":labels";
const solutionKey = draftKey + ":solution";

/** 只写新标签页的临时草稿。原报告/检索式留在原页面，检索内容不出现在网址中。 */
export function openFormulaInWorkbench(formula: string, labels?: FormulaLabels, solution?: string) {
  if (!formula.trim()) return;
  const target = window.open("about:blank", "_blank");
  if (!target) throw new Error("浏览器阻止了新标签页，请允许弹窗后重试，或复制检索式。");
  try {
    target.opener = null;
    target.sessionStorage.setItem(draftKey, formula.trim());
    if (labels) target.sessionStorage.setItem(labelsKey, JSON.stringify(labels));
    if (solution?.trim()) target.sessionStorage.setItem(solutionKey, solution.trim().slice(0, 120000));
    target.location.replace("/patent-search");
  } catch {
    target.close();
    throw new Error("无法传递检索式，请复制后在专利检索中选择“检索式”并粘贴。");
  }
}

export function takeIncomingFormula(onLabels?: (labels: FormulaLabels) => void, onSolution?: (text: string) => void) {
  try {
    const formula = window.sessionStorage.getItem(draftKey);
    if (formula !== null) window.sessionStorage.removeItem(draftKey);
    const raw = window.sessionStorage.getItem(labelsKey);
    if (raw !== null) {
      window.sessionStorage.removeItem(labelsKey);
      try {
        const labels = formulaLabelsSchema.safeParse(JSON.parse(raw));
        if (labels.success && labels.data.formula === formula) onLabels?.(labels.data);
      } catch { /* 旧草稿只有检索式，仍可直接使用。 */ }
    }
    const source = window.sessionStorage.getItem(solutionKey);
    if (source !== null) window.sessionStorage.removeItem(solutionKey);
    if (formula && source) onSolution?.(source);
    return formula;
  } catch {
    // 禁用浏览器存储时仍可手动输入。
    return null;
  }
}
