import { addKeywordExpansion, normalizeKeywordGroups, type KeywordRelationGroup } from "@/modules/patent-search/domain/formula-builder";

const genericTerms = new Set([
  "一种", "包括", "其中", "提高", "改善", "优化", "系统", "装置", "设备", "高效", "智能", "先进", "行为", "判定", "判断",
  "目标", "对象", "数据", "图像", "信息", "信号", "姿态", "参数", "采集", "处理", "分析", "监测", "记录", "流程", "过程", "模块",
  "运行", "启动", "执行", "工作", "操作", "控制", "输出", "输入", "方法", "功能", "机制", "结构", "连接", "技术方案", "提高效率",
  "数据采集", "数据处理", "数据分析", "信息获取", "信息处理", "触发逻辑", "控制逻辑", "处理逻辑", "操作步骤", "采集参数",
  "处理模块", "分析模块", "控制模块", "与", "及", "或", "和", "的", "等", "将", "对", "在", "中", "由", "and", "or", "not",
]);
const equipmentSpec = /^(?:摄像头|摄像机|相机|视频|图像|传感器|雷达|毫米波雷达)?(?:分辨率|帧率|采样率|响应频率|灵敏度|探测距离|角分辨率|传输速率|处理速度|存储容量|时间间隔|数量|尺寸|重量)$/u;
const genericFragments = new Set(["车底", "隐患", "预警", "输出"]);
const normalized = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "").replace(/[‐‑–—−]/g, "-");
// 仅删除已明确列出的轨迹过程定语，不进行同义替换或引入新的技术概念。
const trajectoryPhrase = /(?:毫米波雷达|雷达|目标|物体|车辆|运动)(?:先)?(?:加速|减速|移动|运动)(?:后|随后|再)(?:静止|停止|减速|加速)轨迹/gu;
const trajectoryQualifier = /(?:先)?(?:加速|减速|移动|运动)(?:后|随后|再)(?:静止|停止|减速|加速)(?=轨迹$)/u;

export function refineKeyword(value: string): string {
  const term = value.normalize("NFKC").trim().replace(trajectoryQualifier, "");
  // “高斯过程”“注意力机制”等完整名称不能按后缀一律截去。
  return term.replace(/(识别|检测|判断|判定|分析|处理|控制|调节|执行|工作|启动|运行|采集|监测|记录|输出|输入|预警)(?:机制|流程|过程|功能)$/u, "$1");
}

// 中英文之间可有排版空格，英文单词之间保留边界，防止从 SIMULATION 中截出 IMU。
const sourceText = (text: string) => text.normalize("NFKC").replace(/[‐‑–—−]/g, "-")
  // 保留通信代际标识的大小写，避免把重量 5g 核验为 5G。
  .replace(/[23456]G(?![A-Za-z0-9])|[A-Z]+/g, part => /^\d/.test(part) ? part : part.toLowerCase())
  .replace(/[ \t]+/g, " ").replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, "");

function hasTerm(source: string, term: string) {
  if (!term) return false;
  const latin = /[a-z0-9_]/i;
  for (let at = source.indexOf(term); at >= 0; at = source.indexOf(term, at + 1)) {
    if (latin.test(term[0]) && latin.test(source[at - 1] || "")) continue;
    if (latin.test(term.at(-1)!) && latin.test(source[at + term.length] || "")) continue;
    return true;
  }
  return false;
}

function keywordSource(text: string) {
  const source = sourceText(text);
  const reduced = new Set([...source.matchAll(trajectoryPhrase)].map(match => refineKeyword(match[0])));
  return (term: string) => reduced.has(term) || hasTerm(source, term);
}

/** 概括后的特征与对应原文分别核验，不能跨引文拼接术语，也不能借用其他特征的证据。 */
function groundedTerms(text: string, words: string[], quotes?: string[]): string[] {
  const current = keywordSource(text);
  const references = quotes?.map(keywordSource);
  const accepted = words.map(refineKeyword).filter(term => {
    if (!isKeywordCandidate(term)) return false;
    const key = sourceText(term);
    return current(key) && (!references || references.some(matches => matches(key)));
  });
  // 已识别出两个独立概念时，“甲与乙”不能反过来挤掉甲、乙两个检索词。
  const unique = new Map(accepted.map(term => [normalized(term), term]));
  return [...unique.values()].filter(term => {
    const value = normalized(term);
    for (const connector of value.matchAll(/以及|或者|或是|与|和|及|或/gu)) {
      if (unique.has(value.slice(0, connector.index)) && unique.has(value.slice(connector.index + connector[0].length))) return false;
    }
    return true;
  });
}

/** 只移出纯粹来自另一核心术语内部的片段；原文另有独立出现的技术概念仍保留。 */
export function groundedKeywords(text: string, words: string[], quotes?: string[]): string[] {
  const terms = groundedTerms(text, words, quotes);
  return terms.filter(term => {
    const containers = terms.filter(other => normalized(other) !== normalized(term) && normalized(other).includes(normalized(term)));
    const outside = containers.reduce((source, other) => source.split(sourceText(other)).join("\n"), sourceText(text));
    return !containers.length || hasTerm(outside, sourceText(term));
  });
}

/** 先核对原文的并用和替代关系。模型同义分组不得把明确配合工作的部件合并。 */
export function groupFeatureKeywords(text: string, keywords: string[], proposed: KeywordRelationGroup[] = []): KeywordRelationGroup[] {
  if (keywords.length < 2) return normalizeKeywordGroups(keywords);
  const accepted = new Map(keywords.map(word => [sourceText(word), word]));
  const source = sourceText(text.replace(/\s+OR\s+/gi, "或").replace(/\s+AND\s+/gi, "与"));
  const terms = [...accepted.keys()].sort((first, second) => second.length - first.length)
    .map(term => {
      const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return (/^[a-z0-9_]/.test(term) ? "(?<![a-z0-9_])" : "") + literal +
        (/[a-z0-9_]$/.test(term) ? "(?![a-z0-9_])" : "");
    });
  const occurrences = [...source.matchAll(new RegExp(terms.join("|"), "gu"))];
  const separate = new Map<string, Set<string>>();
  const alternatives: string[][] = [];
  let list: string[] = [];
  for (const [index, first] of occurrences.slice(0, -1).entries()) {
    const second = occurrences[index + 1];
    const connector = source.slice(first.index + first[0].length, second.index).trim().replace(/^\)/, "");
    const left = accepted.get(first[0])!, right = accepted.get(second[0])!;
    // “甲、乙或丙”中的顿号随末项连接词处理，单独的顿号不推断为替代关系。
    if (connector === "、") { list.push(left); continue; }
    const items = [...new Set([...list, left, right])];
    list = [];
    if (/^(?:或|或者|或是|或用|或采用|和\/或)$/u.test(connector)) alternatives.push(items);
    else if (/^(?:\(|,)?(?:又称|也称|亦称|简称|下称|英文简称|缩写为)[:]?$/u.test(connector))
      alternatives.push([left, right]);
    else if (/^(?:与|和|以及|及|并且|配合|连接至?|连接到|串联|并联|联合|结合|搭配)$/u.test(connector)) {
      for (const word of items) {
        if (!separate.has(word)) separate.set(word, new Set());
        for (const other of items) if (other !== word) separate.get(word)!.add(other);
      }
    }
  }
  let groups = normalizeKeywordGroups(keywords);
  function merge(words: string[]) {
    if (words.length < 2) return;
    const members = new Set(groups.filter(group => group.keywords.some(word => words.includes(word)))
      .flatMap(group => group.keywords));
    for (const word of members)
      for (const other of separate.get(word) || []) if (members.has(other)) return;
    for (const term of words.slice(1)) groups = addKeywordExpansion(keywords, groups, words[0], term);
  }
  for (const items of alternatives) merge(items);
  for (const group of proposed) {
    if (group.operator === "OR") merge(group.keywords.flatMap(word => {
      const term = accepted.get(sourceText(refineKeyword(word)));
      return term ? [term] : [];
    }));
  }
  const order = new Map(keywords.map((word, index) => [word, index]));
  const position = (group: KeywordRelationGroup) => Math.min(...group.keywords.map(word => order.get(word)!));
  return groups.sort((first, second) => position(first) - position(second));
}

/** 从原句的分句和并列项挑选完整技术名词，供用户确认。 */
export function sourceKeywordCandidates(text: string, quotes?: string[]): string[] {
  const segments = text.normalize("NFKC").split(/(?:一种|基于|利用|使用|融合的|以及|并且|包括|包含|采用|通过|进行|用于|连接|支持|设置|实现|[，、。；：,;\n]|与|和|及|或者|或是|或|\s+OR\s+)/iu);
  const candidates = new Set<string>();
  for (const segment of segments) {
    const value = segment.trim();
    const noun = value.match(/^[\p{Script=Han}A-Za-z-]{2,16}?(?:模块|装置|系统|设备|处理器|控制器|传感器|接口|开关|继电器|电路|电池|组件|单元|阀门|管路|算法|协议|涂层|合金|机器人|雷达|摄像头)/u)?.[0];
    const acronym = value.match(/^(?:[A-Z][A-Za-z]*[.-]?\d[A-Za-z0-9]*|[A-Z][A-Z0-9-]{1,15}|[23]D|[23456]G)(?![A-Za-z0-9-])/u)?.[0];
    const candidate = noun || acronym;
    if (candidate) candidates.add(candidate);
    const relation = value.slice(acronym?.length || 0).trim().match(/^(?:协同|融合|联合|组合|反馈|联动)(?:定位|识别|检测|控制|调节)/u)?.[0];
    if (relation) candidates.add(relation);
    if (candidates.size >= 24) break;
  }
  return groundedKeywords(text, [...candidates], quotes).slice(0, 4);
}

/** 组成部分只作为待确认的相关概念，不能伪装成同义词或自动参与检索。 */
export function keywordFragmentExpansions(text: string, words: string[], quotes?: string[]) {
  const core = groundedKeywords(text, words, quotes);
  return groundedTerms(text, words, quotes).filter(term => !core.includes(term)).flatMap(term => {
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
  if (!text || genericTerms.has(text.toLowerCase()) || equipmentSpec.test(text)) return false;
  // 规格值仍保留在特征正文中。3D、5G、IPv6、RS-485、H.264 等名称中的数字属于术语本身。
  const withoutIds = text.replace(/(?:ISO|IEC|IEEE|USB|Wi-Fi) \d+(?:\.\d+)*[a-zA-Z]*|[A-Za-z]+[.-]?\d[A-Za-z0-9]*(?:\.\d+[A-Za-z]*)*|(?:[23456]G(?:NR)?|[23]D)(?![A-Za-z0-9])/gu, "");
  if (/\p{N}/u.test(withoutIds) || /[0-9零一二两三四五六七八九十百千万]+(?:毫秒|秒|分钟|小时|米|厘米|毫米|度|摄氏度|赫兹|千赫兹|百分比|次|倍)/u.test(text)) return false;
  if (/[，,、。；;！？!?：:<>≤≥=%°()[\]{}\n\r]/u.test(text)) return false;
  if (/^(?:一种|所述|上述|当|若|如果|利用|根据|基于|针对|然后|以及|并且|为了)/u.test(text)) return false;
  if (/(?:采用|包含|包括|通过|用于|进行|设置于|安装在|连接至|发送至|以便|从而|并且)/u.test(text)) return false;
  if (/(?:取走|伸入|飞入|踢入|离开|放入|取出|移动至|移动到|保持在|启动后|超过|高于|低于|大于|小于)/u.test(text)) return false;
  if (/(?:加速|减速|移动|运动|接近|靠近|识别|检测|采集|判断)(?:后|随后|再)(?:静止|停止|加速|减速|移动|识别|判断|采集)/u.test(text)) return false;
  if (/^(?:从|向).*(?:移动|行驶|运动|伸入|飞入|踢入|离开)/u.test(text)) return false;
  const technicalActionTerm = /^(?:多传感器|传感器|毫米波雷达|雷达|摄像头)(?:目标|轨迹|图像|特征|温度|信号|振动|震动)?(?:检测|识别|采集|跟踪|感知|同步采集)$/u.test(text);
  const nominalMechanism = /(?:融合检测|协同检测|启动控制|反馈控制|自适应调节|目标跟踪|轨迹预测|信号重构|故障诊断|状态估计)$/u.test(text)
    && !/(?:通过|根据|用于|进行|并且|然后|发送给|发送至|将.+(?:输入|转换|发送)|把.+(?:转换|发送))/u.test(text);
  if (!technicalActionTerm && !nominalMechanism && /(?:摄像头|雷达|传感器|控制器|车辆|物体|人员|路人|手部).*(?:采集|拍摄|检测|识别|发送|控制|调节|计算|移动|运行|提高|启动)/u.test(text)) return false;
  if (/^(?:低头|弯腰|伸手|手部).*(?:观察|携带|伸入|移动|放置)/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  if (/\p{Script=Han}\s+\p{Script=Han}/u.test(text) || (!han && (text.length > 60 || text.split(/\s+/).length > 4))) return false;
  return true;
}
