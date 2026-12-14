import type { ReportWorkflowContext } from "../contracts";
import type { ReportData } from "../contracts/export";

const defaultTechnologies = [
  { name: "VR", group: "vr-ar", aliases: /\bVR\b|虚拟现实|\bvirtual reality\b/iu },
  { name: "AR", group: "vr-ar", aliases: /\bAR\b|增强现实|\baugmented reality\b/iu },
  { name: "卫星定位（GNSS）", aliases: /\b(?:GNSS|GPS)\b|北斗(?:定位|导航|卫星)|卫星定位|卫星导航/iu },
  { name: "蓝牙通信", aliases: /\bBluetooth\b|\bBLE\b|蓝牙/iu },
  { name: "Wi-Fi 无线通信", aliases: /\bWi[-‐‑ ]?Fi\b|\bIEEE\s*802\.11\b/iu },
  { name: "近场通信（NFC）", aliases: /\bNFC\b|近场通信/iu },
  { name: "射频识别（RFID）", aliases: /\bRFID\b|射频识别/iu },
  { name: "CAN 总线通信", aliases: /\bCAN\s*(?:FD\b|bus\b|总线|通信)|控制器局域网/iu },
  { name: "LIN 总线通信", aliases: /\bLIN\s*(?:bus\b|总线|通信)|局部互联网络/iu },
  { name: "以太网通信", aliases: /\bEthernet\b|以太网/iu },
  { name: "车载诊断（OBD）", aliases: /\bOBD(?:[- ]?II)?\b|车载诊断|车载故障诊断/iu },
  { name: "空中下载升级（OTA）", aliases: /\bOTA\s*(?:升级|更新)|空中下载升级|空中更新|over[- ]the[- ]air (?:update|upgrade)/iu },
  { name: "二维码识别", aliases: /二维码(?:识别|扫描)|扫描二维码|\bQR code\b/iu },
  { name: "脉宽调制（PWM）", aliases: /\bPWM\b|脉(?:冲宽度|宽)调制/iu },
  { name: "PID 反馈控制", aliases: /\bPID\s*(?:控制|调节|controller\b|control\b)|比例[、－-]?积分[、－-]?微分控制/iu },
  { name: "快速傅里叶变换（FFT）", aliases: /\bFFT\b|快速傅里叶变换/iu },
  { name: "卡尔曼滤波", aliases: /卡尔曼滤波|\bKalman filter(?:ing)?\b/iu },
];

export function getCommonTechnologyReferences(
  state: Pick<ReportWorkflowContext, "disclosure" | "retrievalPlan">,
): ReportData["searchResults"] {
  const structure = state.retrievalPlan?.targetStructure;
  const material = [
    ...(structure?.features.map(feature => feature.text) || []),
    ...(state.disclosure.keyTechnicalFeatures || []),
    state.disclosure.protectionPoints,
    state.disclosure.technicalSolution,
  ].flatMap(text => text?.normalize("NFKC").split(/[。；;！？\n，,]+/u).map(part => part.trim()).filter(Boolean) || []);
  const findOverlap = (pattern: RegExp) => material.find(text => {
    const match = pattern.exec(text);
    if (!match) return false;
    const prefix = text.slice(0, match.index);
    return !/(?:无需|不需要|不依赖|不支持|排除|未|不)(?:采用|使用|应用|涉及|包含|引入)?\s*$/u.test(prefix);
  });

  const confirmed = (structure?.commonKnowledge || []).flatMap(item => {
    if (!item.confirmed) return [];
    const terms = [item.title, item.text].map(text => text.normalize("NFKC").trim());
    const overlap = terms.find(term => term && material.some(text => text.includes(term)));
    return overlap ? [{ id: item.id, title: item.title, similarities: overlap }] : [];
  });
  const defaults = new Map<string, { names: string[]; overlaps: Set<string> }>();
  for (const { name, group, aliases } of defaultTechnologies) {
    if (confirmed.some(item => aliases.test(item.title))) continue;
    const overlap = findOverlap(aliases);
    if (!overlap) continue;
    const id = group || name;
    const reference = defaults.get(id) || { names: [], overlaps: new Set<string>() };
    reference.names.push(name);
    reference.overlaps.add(overlap.slice(0, 240));
    defaults.set(id, reference);
  }
  const references = [...confirmed, ...Array.from(defaults, ([id, reference]) => ({
    id: `default:${id}`,
    title: reference.names.join(" "),
    similarities: [...reference.overlaps].join("。"),
  }))];

  return references.map(reference => ({
    ...reference,
    id: `common-technology:${reference.id}`,
    applicant: "",
    publicationNumber: "",
    publicationDate: "",
    relevance: 0,
    differences: "",
    category: "A",
  }));
}
