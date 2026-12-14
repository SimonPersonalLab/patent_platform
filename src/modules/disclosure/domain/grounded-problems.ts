import { z } from "zod";

export const problemTypes = [
  "描述宽泛", "描述不清", "实现细节缺失", "技术改进不明确", "术语歧义",
  "合规待核查", "图文不匹配", "附图说明不足", "附图缺失", "附图格式", "附图待核查", "其他问题",
] as const;
const problemTypeSchema = z.enum(problemTypes);
type ProblemType = z.infer<typeof problemTypeSchema>;
type ProblemFinding = {
  type: ProblemType;
  problem: string;
  suggestion?: string;
  quote?: string;
};

const findingSchema = z.object({
  issues: z.array(z.object({
    type: problemTypeSchema.optional().catch(undefined),
    // 提示词仍要求短引文；模型复制较长段落时保留完整引文再回查，不能截掉虚构尾句后放行。
    quote: z.string().trim().min(4).max(4000),
    problem: z.string().trim().min(12).max(700),
    suggestion: z.string().trim().min(12).max(700),
  })).max(12),
});

/** 仅携带字段名与条目编号，不将模型正文或用户原文带入诊断。 */
export class ProblemDetectionValidationError extends Error {
  readonly detail = "invalid_schema";
  constructor(readonly field: "issues" | "quote" | "problem" | "suggestion", readonly findingIndex?: number) {
    super("问题检测返回字段未通过校验");
    this.name = "ProblemDetectionValidationError";
  }
}
export class ProblemDetectionGroundingError extends Error {
  readonly detail = "unmatched_quote";
  constructor(readonly findingIndex: number) {
    super("问题检测引用的原文无法定位");
    this.name = "ProblemDetectionGroundingError";
  }
}

function fallbackType(problem: string, visual = false): ProblemType {
  if (visual) {
    if (/不一致|不匹配|冲突|找不到|未显示|图中没有/.test(problem)) return "图文不匹配";
    if (/未解释|缺少.{0,10}说明|说明不足|用途不明/.test(problem)) return "附图说明不足";
    return "附图待核查";
  }
  if (/未上传附图|缺少.{0,8}(?:结构图|流程图)/.test(problem)) return "附图缺失";
  if (/笼统|宽泛|泛泛|只概括/.test(problem)) return "描述宽泛";
  if (/法规依据|合规|强制性标准/.test(problem)) return "合规待核查";
  if (/缩写|术语.{0,8}歧义/.test(problem)) return "术语歧义";
  if (/未说明|未明确|没有明确|未交代|不清/.test(problem)) return "描述不清";
  return "其他问题";
}

/** 保持每条记录占一行，兼容旧版检测结果的存储与传输。 */
export function formatProblemFinding({ type, problem, suggestion, quote }: ProblemFinding): string {
  return [
    `${type}：${problem}`,
    suggestion && `如何修改：${suggestion}`,
    quote && `相关原文：“${quote}”`,
  ].filter(Boolean).join("　").replace(/[\r\n]+/g, " ");
}

export function readProblemFinding(message: string): ProblemFinding | undefined {
  const text = message.replace(/^\d+\.\s*/, "").replace(/^方案问题检测：/, "");
  const image = /^(图\d+)图文核验：/.exec(text);
  const detail = image ? text.slice(image[0].length) : text;
  const [head, ...rest] = detail.split(/　(?=如何修改：|相关原文：“)/);
  const separator = head.indexOf("：");
  const type = separator >= 0 ? problemTypeSchema.safeParse(head.slice(0, separator)) : undefined;
  if (type?.success) {
    const problem = head.slice(separator + 1);
    return {
      type: type.data,
      problem: image ? `${image[1]} ${problem}` : problem,
      suggestion: rest.find(part => part.startsWith("如何修改："))?.slice("如何修改：".length),
      quote: rest.find(part => part.startsWith("相关原文：“"))?.slice("相关原文：“".length, -1),
    };
  }
  const legacy = /^相关原文：“([\s\S]+?)”；具体问题：([\s\S]+?)；修改方向：([\s\S]+)$/.exec(detail);
  if (legacy) {
    const [, quote, problem, suggestion] = legacy;
    return { type: fallbackType(problem, !!image), problem, suggestion, quote };
  }
  if (image) return { type: fallbackType(detail, true), problem: `${image[1]} ${detail}` };
  return undefined;
}

export function groundedQuote(source: string, quote: string): boolean {
  return source.replace(/\s/g, "").includes(quote.replace(/\s/g, ""));
}

const backgroundTypes = new Set<ProblemType>(["描述宽泛", "描述不清", "术语歧义", "其他问题"]);
const quantitativeDetails = /运行参数|设备参数|工艺参数|实验数据|实测数据|测试数据|超标(?:幅度|数据)|判定指标|量化(?:依据|指标|数据)|具体数值|参数(?:范围|数值)|阈值|限值|定量|(?:功率|频率|时长|电流|电耗|成本|能耗)(?:值|数据|数值|范围)|(?:设备|水泵|浆液泵|循环泵)(?:台数|运行组合)|控制裕量/;
const asksForMissingDetails = /未(?:给出|提供|列出|说明|写明|交代|明确)|没有(?:给出|提供|说明)|缺少|缺乏|请(?:先|再|同时)?(?:补充|给出|提供|列出)|需(?:要)?(?:补充|给出|提供|列出)|应(?:补充|给出|提供|列出)/;

/** 背景只检查现有做法和局限是否可理解，参数或定量证明的缺失不算问题。 */
function isBackgroundFinding(finding: ProblemFinding): boolean {
  return backgroundTypes.has(finding.type) && ![finding.problem, finding.suggestion].some(text =>
    text?.split(/[。！？；;\n]/).some(clause =>
      asksForMissingDetails.test(clause) && quantitativeDetails.test(clause),
    ),
  );
}

export function visibleBackgroundProblems(issues: readonly string[]): string[] {
  return issues.flatMap(message => {
    const finding = readProblemFinding(message);
    return finding && isBackgroundFinding(finding) ? [message] : [];
  });
}

/** 每条检测问题必须能回查当前技术方案，不能把模型概括冒充原文。 */
export function groundedProblemText(value: unknown, source: string, section: "techBackground" | "technicalSolution" = "technicalSolution"): string {
  const parsed = findingSchema.safeParse(value);
  if (!parsed.success) {
    const failure = parsed.error.issues[0];
    const index = typeof failure.path[1] === "number" ? failure.path[1] : undefined;
    const field = failure.path[2];
    throw new ProblemDetectionValidationError(
      field === "quote" || field === "problem" || field === "suggestion" ? field : "issues", index,
    );
  }
  const { issues } = parsed.data;
  const seen = new Set<string>();
  return issues.flatMap((issue, index) => {
    const finding = { ...issue, type: issue.type ?? fallbackType(issue.problem) };
    if (section === "techBackground" && !isBackgroundFinding(finding)) return [];
    if (!groundedQuote(source, issue.quote))
      throw new ProblemDetectionGroundingError(index);
    const line = formatProblemFinding(finding);
    if (seen.has(line)) return [];
    seen.add(line);
    return [`${seen.size}. ${line}`];
  }).join("\n");
}
