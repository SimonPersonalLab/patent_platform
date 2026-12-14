const draftKey = "patent-search:incoming-formula";

/** 只写新标签页的临时草稿。原报告/检索式留在原页面，检索内容不出现在网址中。 */
export function openFormulaInWorkbench(formula: string) {
  if (!formula.trim()) return;
  const target = window.open("about:blank", "_blank");
  if (!target) throw new Error("浏览器阻止了新标签页，请允许弹窗后重试，或复制检索式。");
  try {
    target.opener = null;
    target.sessionStorage.setItem(draftKey, formula.trim());
    target.location.replace("/patent-search");
  } catch {
    target.close();
    throw new Error("无法传递检索式，请复制后在专利检索中选择“检索式”并粘贴。");
  }
}

export function takeIncomingFormula() {
  try {
    const formula = window.sessionStorage.getItem(draftKey);
    if (formula !== null) window.sessionStorage.removeItem(draftKey);
    return formula;
  } catch {
    // 禁用浏览器存储时仍可手动输入。
    return null;
  }
}
