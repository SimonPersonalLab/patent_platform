export type DisclosureKeywordSource = {
  inventionName: string;
  technicalSolution: string;
  protectionPoints?: string;
};

/** 初始关键词只读取这三个栏目，不把背景、效果或特征分析长句传给提词模型。 */
export function getDisclosureKeywordSource(disclosure: DisclosureKeywordSource) {
  return {
    inventionName: disclosure.inventionName.trim(),
    technicalSolution: disclosure.technicalSolution.trim(),
    protectionPoints: disclosure.protectionPoints?.trim() || "",
  };
}

/** 拦截已知的抽象算法/模型词，避免模型将它们误标为对象或结构后混入。 */
export function isNonEntityKeyword(term: string) {
  const compact = term.replace(/[\s（）()_-]/g, "").toLocaleLowerCase();
  return /^(?:模型预测控制(?:mpc)?|mpc|modelpredictivecontrol|离散状态空间模型|discretestatespacemodel|递推最小二乘(?:法|算法)?(?:rls)?|rls|recursiveleastsquares)$/.test(compact) ||
    /(?:算法|数学模型|状态空间模型|控制策略|控制方法|计算方法|辨识方法|估计方法|优化方法|最小二乘法)$/.test(compact);
}

export function disclosureSearchLimits(disclosure: DisclosureKeywordSource) {
  const complex = Object.values(getDisclosureKeywordSource(disclosure)).join("").length > 3000;
  return { keywords: complex ? 12 : 8, ipcCodes: complex ? 8 : 5 };
}

export const disclosureKeywordRules = `关键词仅从交底书标题（inventionName）、核心技术方案（technicalSolution）、技术保护点（protectionPoints）提取，不能从背景技术、技术问题、技术领域或有益效果栏目补词。
提取对象、结构、具体效果、部件和应用五类要素，材料可作为部件/结构的限定词。例如对象：电池模块、电池包、储能模块；结构：散热、冷却、热管理、导热结构；效果：降温、均温、热失控防护；部件：散热片、液冷板、导热垫；应用：新能源汽车、储能系统。具体效果必须在允许的三个栏目中有原文依据。
不提取通用技术名词、算法、数学模型、控制方法或抽象策略，即使它们有专门名称也排除。例如“模型预测控制/MPC”“离散状态空间模型”“递推最小二乘法/RLS”均不得提取；不能把这些词误标为技术对象或结构。“控制器”“传感器”等原文实际描述的实体部件仍可提取。
不要提取“提高效率”等空泛性能收益或目的描述；不要提取“采集数据、计算参数、执行控制、输出结果”等动作或过程步骤，也不要将完整步骤句子当作关键词。
模板标题、填写说明、占位文字和示例内容都不是本方案的关键词。每个词必须在上述三个栏目的实际内容中有原文依据，不得联想补充未记载的技术。
通常提取3至8个关键词，复杂的长文本、多对象或多结构方案可适当增加至12个，按核心相关程度排列去重。不足3个时如实返回，不得为凑数编造。`;
