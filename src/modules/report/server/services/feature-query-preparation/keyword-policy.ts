import { addKeywordExpansion, normalizeKeywordGroups, type KeywordRelationGroup } from "@/modules/patent-search/domain/formula-builder";

const genericTerms = new Set(["一种", "包括", "其中", "提高", "改善", "优化", "系统", "装置", "设备", "高效", "智能", "先进", "行为", "判定", "判断", "目标", "对象", "数据", "图像", "信息", "信号", "姿态", "参数", "采集", "处理", "分析", "监测", "记录", "流程", "过程", "模块"]);
const genericFragments = new Set(["车底", "隐患", "预警", "输出"]);
const normalized = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "").replace(/[‐‑–—−]/g, "-");
// 仅删除已明确列出的轨迹过程定语，不进行同义替换或引入新的技术概念。
const trajectoryPhrase = /(?:毫米波雷达|雷达|目标|物体|车辆|运动)(?:先)?(?:加速|减速|移动|运动)(?:后|随后|再)(?:静止|停止|减速|加速)轨迹/gu;
const trajectoryQualifier = /(?:先)?(?:加速|减速|移动|运动)(?:后|随后|再)(?:静止|停止|减速|加速)(?=轨迹$)/u;

export function refineKeyword(value: string): string {
  return value.normalize("NFKC").trim().replace(trajectoryQualifier, "").replace(/(?:机制|流程|过程|功能)$/u, "");
}

/** 核心词来自原句，或来自原句中可确定的定语删除；不允许任意跨词拼接。 */
function groundedTerms(text: string, words: string[]): string[] {
  const source = normalized(text);
  const reducedSources = [...text.normalize("NFKC").matchAll(trajectoryPhrase)].map(match => normalized(refineKeyword(match[0])));
  const accepted = words.map(refineKeyword).filter(term => isKeywordCandidate(term) && (source.includes(normalized(term)) || reducedSources.includes(normalized(term))));
  return [...new Map(accepted.map(term => [normalized(term), term])).values()];
}

/** 只移出纯粹来自另一核心术语内部的片段；原文另有独立出现的技术概念仍保留。 */
export function groundedKeywords(text: string, words: string[]): string[] {
  const terms = groundedTerms(text, words);
  return terms.filter(term => {
    const containers = terms.filter(other => normalized(other) !== normalized(term) && normalized(other).includes(normalized(term)));
    const outside = containers.reduce((source, other) => source.split(normalized(other)).join("\n"), normalized(text));
    return !containers.length || outside.includes(normalized(term));
  });
}

/** 仅对已通过来源校验的核心词分组，补足原文相邻的显式替代项。 */
export function groupFeatureKeywords(text: string, keywords: string[], proposed: KeywordRelationGroup[] = []): KeywordRelationGroup[] {
  if (keywords.length < 2) return normalizeKeywordGroups(keywords);
  const accepted = new Map(keywords.map(word => [normalized(word), word]));
  const source = normalized(text.replace(/\s+OR\s+/gi, "或"));
  let groups = normalizeKeywordGroups(keywords);
  for (const group of proposed) {
    if (group.operator !== "OR") continue;
    const terms = group.keywords.flatMap(word => {
      const term = accepted.get(normalized(refineKeyword(word)));
      return term ? [term] : [];
    });
    for (const term of terms.slice(1)) groups = addKeywordExpansion(keywords, groups, terms[0], term);
  }
  const terms = [...accepted.keys()].sort((first, second) => second.length - first.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const occurrences = [...source.matchAll(new RegExp(terms.join("|"), "gu"))];
  for (const [index, first] of occurrences.slice(0, -1).entries()) {
    const second = occurrences[index + 1];
    const connector = source.slice(first.index + first[0].length, second.index);
    if (/^(?:或|或者|或是|又称|也称|亦称)$/u.test(connector))
      groups = addKeywordExpansion(keywords, groups, accepted.get(first[0])!, accepted.get(second[0])!);
  }
  const order = new Map(keywords.map((word, index) => [word, index]));
  const position = (group: KeywordRelationGroup) => Math.min(...group.keywords.map(word => order.get(word)!));
  return groups.sort((first, second) => position(first) - position(second));
}

/** 从原句的分句和并列项挑选完整技术名词，供用户确认。 */
export function sourceKeywordCandidates(text: string): string[] {
  const segments = text.split(/(?:以及|并且|包括|包含|采用|通过|进行|用于|连接|支持|设置|实现|[，、。；：,;\n]|与|和|及|或者|或是|或|\s+OR\s+)/iu);
  const candidates = segments.map(segment => segment.trim().match(
    /^[\p{Script=Han}A-Za-z-]{2,16}?(?:模块|装置|系统|设备|处理器|控制器|传感器|接口|开关|继电器|电路|电池|组件|单元|阀门|管路|算法|协议|涂层|合金)/u,
  )?.[0]).filter((term): term is string => !!term);
  return groundedKeywords(text, candidates).slice(0, 4);
}

/** 组成部分只作为待确认的相关概念，不能伪装成同义词或自动参与检索。 */
export function keywordFragmentExpansions(text: string, words: string[]) {
  const core = groundedKeywords(text, words);
  return groundedTerms(text, words).filter(term => !core.includes(term)).flatMap(term => {
    const sourceTerm = core.filter(other => normalized(other).includes(normalized(term))).sort((a, b) => b.length - a.length)[0];
    return sourceTerm && isKeywordExpansionCandidate(sourceTerm, term) ? [{ term, sourceTerm, relation: "RELATED" as const }] : [];
  });
}

export function isKeywordExpansionCandidate(sourceTerm: string, term: string) {
  return isKeywordCandidate(term) && !(normalized(sourceTerm).includes(normalized(term)) && genericFragments.has(normalized(term)));
}

/** 限制模型输出的形态；是否为正确名词和技术含义仍需用户核对。 */
export function isKeywordCandidate(value: string): boolean {
  const text = value.normalize("NFKC").trim();
  if (!text || genericTerms.has(text.toLocaleLowerCase())) return false;
  // 数字限定留在技术特征中，不进入模型推荐的关键词。
  if (/\p{N}/u.test(text) || /[零一二两三四五六七八九十百千万]+(?:毫秒|秒|分钟|小时|米|厘米|毫米|度|摄氏度|赫兹|千赫兹|百分比|次|倍)/u.test(text)) return false;
  if (/[，,。；;！？!?：:<>≤≥=()[\]{}\n\r]/u.test(text)) return false;
  if (/^(?:当|若|如果|通过|根据|基于|针对|然后|以及|并且)/u.test(text)) return false;
  if (/(?:取走|伸入|飞入|踢入|离开|放入|取出|移动至|移动到|保持在|启动后|超过|高于|低于|大于|小于)/u.test(text)) return false;
  if (/(?:加速|减速|移动|运动|接近|靠近|识别|检测|采集|判断)(?:后|随后|再)(?:静止|停止|加速|减速|移动|识别|判断|采集)/u.test(text)) return false;
  if (/(?:从|向).*(?:移动|行驶|运动|伸入|飞入|踢入|离开)/u.test(text)) return false;
  const technicalActionTerm = /^(?:多传感器|传感器|毫米波雷达|雷达|摄像头)(?:目标|轨迹|图像|特征|温度|信号|振动|震动)?(?:检测|识别|采集|跟踪|感知|同步采集)$/u.test(text);
  const nominalMechanism = /(?:融合检测|协同检测|启动控制|反馈控制|自适应调节|目标跟踪|轨迹预测|信号重构|故障诊断|状态估计)$/u.test(text)
    && !/(?:通过|根据|用于|进行|并且|然后|发送给|发送至|将.+(?:输入|转换|发送)|把.+(?:转换|发送))/u.test(text);
  if (!technicalActionTerm && !nominalMechanism && /(?:摄像头|雷达|传感器|控制器|车辆|物体|人员|路人|手部).*(?:采集|拍摄|检测|识别|发送|控制|调节|计算|移动|运行|提高|启动)/u.test(text)) return false;
  if (/^(?:低头|弯腰|伸手|手部).*(?:观察|携带|伸入|移动|放置)/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  if ((han && /\s/u.test(text)) || (!han && (text.length > 60 || text.split(/\s+/).length > 4))) return false;
  return true;
}
