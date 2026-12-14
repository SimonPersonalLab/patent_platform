export type Quantity = { id: string; quote: string; context: string; value: number; unit: string; dimension: string; relation: string; start: number; end: number };
const units: Record<string, [string, number, number?]> = {
  m: ["length", 1], mm: ["length", .001], cm: ["length", .01], km: ["length", 1000], 米: ["length", 1], 毫米: ["length", .001], 厘米: ["length", .01], 千米: ["length", 1000],
  s: ["time", 1], ms: ["time", .001], min: ["time", 60], h: ["time", 3600], 秒: ["time", 1], 毫秒: ["time", .001], 分钟: ["time", 60], 小时: ["time", 3600],
  Hz: ["frequency", 1], kHz: ["frequency", 1000], MHz: ["frequency", 1e6],
  W: ["power", 1], kW: ["power", 1000], 瓦: ["power", 1], 千瓦: ["power", 1000],
  V: ["voltage", 1], mV: ["voltage", .001], kV: ["voltage", 1000], A: ["current", 1], mA: ["current", .001],
  // g 也常表示重力加速度，不在缺少量纲说明时自动换算为克。
  kg: ["mass", 1], 克: ["mass", .001], 千克: ["mass", 1],
  "m/s": ["speed", 1], "km/h": ["speed", 1 / 3.6],
  J: ["energy", 1], kJ: ["energy", 1000], Wh: ["energy", 3600], kWh: ["energy", 3600000],
  Pa: ["pressure", 1], kPa: ["pressure", 1000], MPa: ["pressure", 1e6],
  "℃": ["temperature", 1], "°C": ["temperature", 1], 摄氏度: ["temperature", 1], K: ["temperature", 1, -273.15],
  "%": ["percent", 1], "％": ["percent", 1], "°": ["angle", 1], 度: ["angle", 1],
  个百分点: ["percentPoint", 1], 百分点: ["percentPoint", 1],
};
const cnDigits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function chineseNumber(text: string): number {
  if (/^[零〇一二两三四五六七八九]+$/.test(text)) return Number([...text].map(c => cnDigits[c]).join(""));
  let total = 0, section = 0, digit = 0;
  for (const c of text) {
    if (c in cnDigits) digit = cnDigits[c];
    else if (c === "万") { total += (section + digit) * 10000; section = digit = 0; }
    else { section += (digit || 1) * ({ 十: 10, 百: 100, 千: 1000 }[c] || 0); digit = 0; }
  }
  return total + section + digit;
}
const numeral = "(?:[+-]?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?|[零〇一二两三四五六七八九十百千万]+(?:点[零〇一二三四五六七八九]+)?)";
// 完整读取复合单位，防止把 kWh 截成 kW 或把 mm/s 截成 mm。
const unitPattern = "(?:[A-Za-zΩμ°][A-Za-z0-9Ωμ°²³]*(?:[·./][A-Za-z0-9²³]+)*|℃|摄氏度|毫秒|分钟|小时|毫米|厘米|千米|千克|千瓦|个百分点|百分点|米|秒|克|瓦|度|个|台|相|路|次|种|[%％])";
const attachedUnit = new RegExp("^[\\t \\u3000]*" + unitPattern);

function clean(text: string) {
  // 保留原文偏移，数值、条件和对象仍可逐项定位。
  const blank = (match: string) => " ".repeat(match.length);
  return text.replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10))
    .replace(/^[\t \u3000]*(?:\[\d{4}\]|［\d{4}］|\d+[、．)）]|\d+\.(?=\s|[^\d])|[（(]\d+[）)])[\t \u3000]*/gm,
      (match, offset: number, input: string) =>
        /^\s*[（(]/.test(match) && attachedUnit.test(input.slice(offset + match.length)) ? match : blank(match))
    .replace(/((?:权利要求|(?:如|见|按|附|示意|结构|流程)图|(?<![\p{L}\d])图|步骤[\t ]*[Ss]?)[\t ]*)\d+(?![\d.]|[eE][+-]?\d)/gu,
      (match, label: string, offset: number, input: string) =>
        attachedUnit.test(input.slice(offset + match.length)) ? match : label + blank(match.slice(label.length)))
    .replace(/((?:模|板|座|壳|体|孔|槽|管|轴|针|杆|柱|盖|套|块|阀|泵|轮|臂|件|门|框|腔|口|器|机|模块|系统|机构|装置|组件|单元|电路|传感器)[\t \u3000 ]*)[（(][\t \u3000 ]*\d+[a-z]?[\t \u3000 ]*[）)]/giu,
      (match, label: string, offset: number, input: string) =>
        attachedUnit.test(input.slice(offset + match.length)) ? match : label + blank(match.slice(label.length)))
    .replace(/[（(][\t \u3000 ]*[+-]?\d+(?:\.\d+)?[\t \u3000 ]*[）)]/g,
      (match, offset: number, input: string) =>
        attachedUnit.test(input.slice(offset + match.length)) ? " " + match.slice(1, -1) + " " : match);
}
function numberValue(raw: string): number {
  return /[\u4e00-\u9fff]/.test(raw) ? Number(raw.split("点").map((part, i) => i ? [...part].map(c => cnDigits[c]).join("") : String(chineseNumber(part))).join(".")) : Number(raw);
}

export function extractQuantities(text: string, prefix: string): Quantity[] {
  const normalized = clean(text), found: Quantity[] = [];
  const regex = new RegExp(`(不低于|不高于|不小于|不大于|大于等于|小于等于|至少|至多|超过|低于|高于|大于|小于|约|≥|≤|>=|<=|>|<|=|±)?\\s*(百分之)?(${numeral})(?:\\s*(${unitPattern}))?`, "g");
  for (const match of normalized.matchAll(regex)) {
    const start = match.index!, end = start + match[0].length;
    // 一般叙述词、步骤名、段号和型号不当作测量值；中文数量必须带单位。
    const isChinese = /[\u4e00-\u9fff]/.test(match[3]);
    if (isChinese && !match[4] && !match[2]) continue;
    if (isChinese && match[4] === "种" && ["一", "两"].includes(match[3])) continue;
    if (/[A-Za-z_]/.test(normalized[start - 1] || "") && !match[4]) continue;
    let unit = match[2] ? "%" : match[4] || "";
    let value = numberValue(match[3]);
    if (!Number.isFinite(value)) continue;
    const known = units[unit];
    const dimension = known?.[0] || `literal:${unit}`;
    if (known) value = value * known[1] + (known[2] || 0);
    const left = Math.max(normalized.lastIndexOf("。", start - 1), normalized.lastIndexOf("；", start - 1), normalized.lastIndexOf("\n", start - 1)) + 1;
    const next = normalized.slice(end).search(/[。；\n]/);
    const right = next < 0 ? text.length : end + next + 1;
    let relation = match[1] || "=";
    relation = ({ 不低于: ">=", 不小于: ">=", 大于等于: ">=", 至少: ">=", "≥": ">=", 不高于: "<=", 不大于: "<=", 小于等于: "<=", 至多: "<=", "≤": "<=", 超过: ">", 高于: ">", 大于: ">", 低于: "<", 小于: "<" } as Record<string, string>)[relation] || relation;
    if (relation === "=") {
      const suffix = normalized.slice(end).match(/^\s*(以上|以下|以内|左右|上下)/)?.[1];
      if (suffix) relation = ({ 以上: ">=", 以下: "<=", 以内: "<=", 左右: "约", 上下: "约" } as Record<string, string>)[suffix];
    }
    // 位置两侧原文提供给模型，用于判断区间端点、条件、对象及单位继承。
    found.push({ id: `${prefix}${found.length + 1}`, quote: text.slice(start, end).trim(), context: text.slice(Math.max(left, start - 400), Math.min(right, end + 400)), value, unit, dimension, relation, start, end });
  }
  for (const range of normalized.matchAll(new RegExp(`(${numeral})\\s*[-~～至到—]\\s*(${numeral})\\s*(${unitPattern})`, "g"))) {
    const start = range.index!, end = start + range[0].length;
    const endpoints = found.filter(item => item.end > start && item.start < end);
    if (endpoints.length !== 2) continue;
    const unit = range[3], known = units[unit];
    endpoints.forEach((item, index) => {
      item.value = numberValue(range[index + 1]) * (known?.[1] || 1) + (known?.[2] || 0);
      item.unit = unit; item.dimension = known?.[0] || `literal:${unit}`;
      item.relation = index === 0 ? "rangeLower" : "rangeUpper";
    });
  }
  return found;
}

/** 兼容保存前的百分比来源检查；语义核验在章节优化服务中完成。 */
export function unsupportedPercentages(text: string, evidence: string): string[] {
  const sources = extractQuantities(evidence, "S").filter(item => item.dimension === "percent");
  return extractQuantities(text, "C").filter(item => item.dimension === "percent" && !sources.some(source => Math.abs(source.value - item.value) < 1e-10)).map(item => item.quote);
}

export type QuantityCheck = { candidateId: string; sourceId: string | null; status: "supported" | "unsupported" | "uncertain"; sameObject: boolean; sameConditions: boolean; sameMeaning: boolean; reason: string };
export function validateQuantityChecks(candidates: Quantity[], sources: Quantity[], checks: QuantityCheck[]): string[] {
  const issues: string[] = [];
  for (const candidate of candidates) {
    const matches = checks.filter(check => check.candidateId === candidate.id);
    const check = matches[0], source = sources.find(item => item.id === check?.sourceId);
    const label = `${candidate.quote}（${candidate.context.slice(0, 150)}）`;
    if (matches.length !== 1 || !source || check.status !== "supported" || !check.sameObject || !check.sameConditions || !check.sameMeaning) {
      issues.push(`${label}：${check?.reason || "未完成对象、单位及条件的来源核验"}`); continue;
    }
    const tolerance = Math.max(1, Math.abs(source.value), Math.abs(candidate.value)) * Number.EPSILON * 8;
    if (candidate.dimension !== source.dimension || Math.abs(candidate.value - source.value) > tolerance || candidate.relation !== source.relation)
      issues.push(`${label}：与来源“${source.quote}”的数值、单位或比较条件不等价`);
  }
  if (checks.some(check => !candidates.some(candidate => candidate.id === check.candidateId))) issues.push("数值复核引用了未知候选编号");
  return issues;
}
