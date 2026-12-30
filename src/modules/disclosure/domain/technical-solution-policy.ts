import type { DisclosureState, ModelResult } from "../contracts";
import { tablePlacementsForQuotes, updateTablePlacements, withoutTableMarkers } from "./disclosure-tables";

export class TechnicalSolutionPolicyError extends Error {}

export const technicalSolutionInputLabel = "用户编辑：technicalSolution";
export const technicalSolutionReminder =
  "请补充核心技术方案的具体组成、实现步骤或连接关系。";

/** 逐字校验整组引文；任何伪造、重复或乱序引用都不能成为方案正文。 */
export function resolveTechnicalSolutionQuotes(
  state: DisclosureState,
  quotes: DisclosureState["technicalSolutionQuotes"],
): string {
  if (!quotes?.length) return "";
  let previousSource = -1;
  let previousEnd = -1;
  const parts: string[] = [];
  for (const item of quotes) {
    const sourceIndex = state.sources.findIndex(
      (source) => source.id === item.sourceId,
    );
    if (sourceIndex < 0 || sourceIndex < previousSource) return "";
    const source = state.sources[sourceIndex];
    const start = source.text.indexOf(
      item.quote,
      sourceIndex === previousSource ? previousEnd : 0,
    );
    if (start < 0) return "";
    previousSource = sourceIndex;
    previousEnd = start + item.quote.length;
    parts.push(item.quote);
  }
  const text = parts.join("\n");
  return text.length <= 40000 ? text : "";
}

/** 仅信任用户编辑原文或用户材料的逐字引文，不信任历史 AI 正文。 */
export function getUserTechnicalSolution(state: DisclosureState): string {
  const manual = state.sources.findLast(
    (source) => source.label === technicalSolutionInputLabel,
  );
  if (manual?.text) return manual.text;
  if (
    manual &&
    !state.technicalSolutionQuotes?.every(
      (item) =>
        state.sources.findIndex((source) => source.id === item.sourceId) >
        state.sources.indexOf(manual),
    )
  )
    return "";
  return withoutTableMarkers(resolveTechnicalSolutionQuotes(state, state.technicalSolutionQuotes));
}

/** 材料整理只能复制可核验的用户原文，不能通过章节补丁生成核心方案。 */
export function applyExtractedUserSolution(
  state: DisclosureState,
  result: ModelResult,
): DisclosureState {
  const manual = state.sources.findLast(
    (source) => source.label === technicalSolutionInputLabel,
  );
  if (manual?.text) return state;
  if (
    manual &&
    !result.technicalSolutionQuotes?.every(
      (item) =>
        state.sources.findIndex((source) => source.id === item.sourceId) >
        state.sources.indexOf(manual),
    )
  )
    return state;
  const original = resolveTechnicalSolutionQuotes(state, result.technicalSolutionQuotes);
  if (!original) return state;
  const text = withoutTableMarkers(original);
  // 回导仅含表格的方案时保留附表，仍要求工程师补充方案正文。
  if (!text.trim() && !tablePlacementsForQuotes(state, "technicalSolution", result.technicalSolutionQuotes).length)
    return state;
  const placements = updateTablePlacements(state, "technicalSolution", result.technicalSolutionQuotes);
  if (!text.trim()) return { ...state, tablePlacements: placements };
  return {
    ...state,
    technicalSolutionQuotes: result.technicalSolutionQuotes,
    ...(placements ? { tablePlacements: placements } : {}),
    solutionBlocks: [{ id: "solution", content: text }],
    sections: { ...state.sections, technicalSolution: text },
  };
}

/** 核心方案的检测与校对只过滤明显无效的输入。短句、缩写和专业术语交给全文检测。 */
export function inspectSolutionInput(text: string) {
  const compact = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, "");
  const valid = /[\p{L}\p{N}]/u.test(compact) &&
    !/^(?:待补充|待填写|待完善|未填写|暂无|此处填写|请输入技术方案|TODO|TBD|N\/A|XXX+)[。.!！…]*$/i.test(compact) &&
    !/^(.)\1{5,}$/u.test(compact);
  return {
    ready: valid,
    message: valid ? "" : "请填写技术方案正文，说明要解决的问题和具体做法。",
  };
}

/** 兼容旧版背景撰写的依据检查。材料提取和方案完整度评估均不使用该词表。 */
export function inspectTechnicalSolution(text: string) {
  const content = text.trim();
  if (!content)
    return {
      ready: false,
      message: `材料中未找到核心技术方案。${technicalSolutionReminder}`,
    };
  const concreteAction =
    /采集|检测|读取|接收|计算|比较|判断|调节|控制|输出|发送|连接|安装|固定|传输|识别|过滤|转换|存储|匹配|混合|加热|冷却|压制|成型|反应|切换|驱动|输入|处理|排序|训练|编码|解码|焊接|装配|合成|提取|生成/;
  const concreteObject =
    /传感器|控制器|处理器|模块|模组|电池|电机|泵|阀|管|板|轴|壳|电路|接口|数据|信号|温度|压力|流量|图像|文本|特征|参数|阈值|记录|文件|请求|材料|溶液|原料|输入|输出|节点|设备|部件|组件|样本|模型|网络|电压|电流|转速|通道/;
  const implementation = content
    .replace(
      /(?:从而|以便|旨在|实现智能|实现高效|提升效率|提高效率|提高可靠性|改善体验)[\s\S]*/g,
      "",
    )
    .replace(
      /AI|智能化?|先进|创新|高效|可靠|自动化?|系统|技术|方案|功能|算法|进行|对|的|实现|采用|使用|通过|以及|并且|[\s，。；、,.!?！？:：]/g,
      "",
    );
  const vague =
    content.replace(/[\s，。；、,.!?！？:：]/g, "").length < 20 ||
    implementation.length < 12 ||
    !concreteAction.test(content) ||
    !concreteObject.test(content);
  return {
    ready: !vague,
    message: vague ? "核心技术方案较空泛，请补充具体实现步骤或连接关系。" : "",
  };
}

/** 只接受断句、排版和限定的同义表达，逻辑关系及技术描述仍按原顺序校验。 */
export function isTechnicalSolutionPolish(original: string, candidate: string) {
  if (!original.trim() || !candidate.trim()) return false;
  const numbers = (text: string) =>
    (text.match(/[+-]?\s*\d+(?:\.\d+)?/g) || []).map((value) =>
      value.replace(/\s/g, ""),
    );
  if (JSON.stringify(numbers(original)) !== JSON.stringify(numbers(candidate)))
    return false;
  const normalize = (text: string) =>
    text
      .replace(/^\s*[-•]\s+/gm, "")
      .replace(
        /进行(?=采集|检测|计算|比较|判断|调节|控制|处理|存储|识别|传输)/g,
        "",
      )
      .replace(/(?:在此之后|在此之前|在此期间|以便于|与此同时)/g, (phrase) => ({
        在此之后: "之后",
        在此之前: "之前",
        在此期间: "期间",
        以便于: "以便",
        与此同时: "同时",
      })[phrase] || phrase)
      // 只归并分句开头的同类连接词。因果、转折、先后和并列不能互换。
      .replace(/(^|[，。；！？\n])[ \t]*(?:因此|因而|所以)/g, "$1因此")
      .replace(/(^|[，。；！？\n])[ \t]*(?:然而|但是)/g, "$1然而")
      .replace(/(^|[，。；！？\n])[ \t]*(?:然后|随后)/g, "$1随后")
      .replace(/(^|[，。；！？\n])[ \t]*(?:此外|另外)/g, "$1此外")
      .replace(/(^|[，。；！？\n])[ \t]*(?:如果|若(?!干))(?=[^，,。；：！？\n]{1,120}[，,])/g, "$1如果")
      // 保留公式和标识符中的 ASCII 标点及词间分隔，避免 A:B 和 AB 被视为相同。
      .replace(/(?<=[A-Za-z0-9_])\s+(?=[A-Za-z0-9_])/g, "\u0000")
      .replace(/[\s，。；、：]/g, "");
  return normalize(original) === normalize(candidate);
}
