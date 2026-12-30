import {
  sectionsSchema,
  type DisclosureState,
  type ModelResult,
  type SectionKey,
} from "../contracts";
import {
  resolveTechnicalSolutionQuotes,
  inspectSolutionInput,
} from "./technical-solution-policy";
import {
  isCleanExtractedBasicInfo,
  materialBasicInfoLabels,
  normalizeMaterialHeading,
} from "./material-basic-info";
import { patentSpecificationSections } from "./patent-specification";
import { tablePlacementsForQuotes } from "./disclosure-tables";

type Quotes = NonNullable<ModelResult["technicalSolutionQuotes"]>;
const aliases: Record<SectionKey, string[]> = {
  inventionName: ["发明名称", "发明创造名称", "专利名称", "技术名称"],
  contactPerson: [
    "联系人",
    "发明联系人",
    "技术联系人",
    "交底书联系人",
    "技术交底联系人",
    "撰写人",
  ],
  applicationType: ["申请类型", "专利申请类型", "专利类型"],
  technicalField: ["技术领域", "所属技术领域", "发明所属领域", "所属领域"],
  techBackground: [
    "技术背景",
    "本发明的技术背景",
    "背景技术",
    "现有技术",
    "现有技术方案",
    "现有技术的技术方案",
    "现有技术存在的问题",
    "现有技术的缺点",
    "现有技术的缺点及存在的问题",
    "技术问题",
    "要解决的技术问题",
    "本发明要解决的技术问题",
    "技术背景与问题",
    "背景技术及存在的问题",
  ],
  technicalSolution: [
    "技术方案",
    "核心技术方案",
    "核心技术方案与实施方式",
    "本发明的技术方案",
    "本发明技术方案",
    "本申请的技术方案",
    "发明的技术方案",
    "技术方案与实施方式",
    "技术方案及具体实施方式",
    "具体实施方式",
    "实施方式",
    "具体实施例",
    "实施例",
    "本发明的具体实施方式",
  ],
  beneficialEffects: [
    "有益效果",
    "本发明的有益效果",
    "本发明有益效果",
    "本发明技术方案带来的有益效果",
    "本发明的技术方案带来的有益效果",
    "技术效果",
    "本发明的优点",
    "本发明的优点和有益效果",
    "本发明的技术效果",
  ],
  protectionPoints: [
    "技术关键点",
    "本发明的技术关键点",
    "关键技术点",
    "欲保护点",
    "保护点",
    "本发明的关键点和欲保护点",
    "本发明的技术关键点和欲保护点",
    "本发明的技术关键点和欲保护点是什么",
    "技术关键点和欲保护点",
    "技术关键点及欲保护点",
    "技术关键点和保护点",
    "技术关键点与保护点",
    "关键点和欲保护点",
    "拟保护的技术要点",
  ],
};
const compact = (text: string) => text.replace(/\s/g, "");
/** 显式标记的模板备注，以单元格制表符或空段为边界；不改写来源原文。 */
export function materialNoteRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const marker = /[\[［【]\s*备注\s*[\]］】]/g;
  for (const match of text.matchAll(marker)) {
    const start = match.index;
    if (ranges.some((range) => start < range.end)) continue;
    const tail = text.slice(start);
    const boundary = tail.search(/\t|\r?\n\s*\r?\n/);
    const firstLine = tail.search(/\r?\n/);
    // 没有明确的单元格/空段边界时只排除备注所在行，避免误删后续正文。
    const end = boundary >= 0 ? start + boundary : firstLine >= 0 ? start + firstLine : text.length;
    ranges.push({ start, end });
  }
  return ranges;
}
export function materialQuoteOutsideNotes(source: string, quote: string): boolean {
  const ranges = materialNoteRanges(source);
  let from = 0;
  let found = false;
  while (from <= source.length - quote.length) {
    const start = source.indexOf(quote, from);
    if (start < 0) break;
    found = true;
    // 重复文字在备注和正文均出现时位置无法可靠确认，不自动采纳。
    if (ranges.some((range) => start < range.end && start + quote.length > range.start)) return false;
    from = start + 1;
  }
  return found;
}
export function isMaterialPlaceholder(text: string) {
  return text
    .split(/[\r\n]+/)
    .filter((line) => line.trim())
    .every((line) =>
      /^(?:\{\{[^{}]+\}\}|[（(]?(?:请|此处|这里|待填写|待补充|待确认|例如|示例)[\s\S]*|[\s_\-—.。…/（）()]+|无|暂无|略)$/.test(
        line.trim(),
      ),
    );
}
const headings = new Map<string, SectionKey | null>();
for (const [section, names] of Object.entries(aliases))
  for (const name of names)
    headings.set(normalizeMaterialHeading(name), section as SectionKey);
for (const name of [
  "基本信息",
  "本发明",
  "发明内容",
  "附图",
  "附图说明",
  "说明书附图",
  "术语解释",
  "关键术语释义",
  "参考文献",
  "对比文件",
  "参考专利",
  "备注",
  "其他",
  "联系电话",
  "联系电话及邮箱",
  "电子邮箱",
  "邮箱",
  "申请人",
  "发明人",
  "地址",
  "单位",
  "撰写日期",
])
  headings.set(normalizeMaterialHeading(name), null);
const basicOnlyHeadings = new Set(
  materialBasicInfoLabels
    .map(normalizeMaterialHeading)
    .filter((name) => !headings.has(name)),
);

function heading(line: string) {
  const note = line.search(/[\[［【]\s*备注\s*[\]］】]/);
  if (note >= 0) line = line.slice(0, note).trimEnd().replace(/[:：\t]\s*$/, "");
  const prefix =
    line.match(
      /^\s*(?:#{1,6}\s*)?(?:(?:第[\d一二三四五六七八九十百]+[章节部分]+|[（(]?\d+(?:[.．]\d+)*[）).．、]?|[（(]?[一二三四五六七八九十]+[）)、.．])\s*)?/,
    )?.[0].length ?? 0;
  const text = line.slice(prefix);
  const delimiter = text.search(/[:：\t]/);
  const name = normalizeMaterialHeading(
    delimiter < 0 ? text : text.slice(0, delimiter),
  );
  if (!headings.has(name) && !basicOnlyHeadings.has(name)) return null;
  return {
    section: headings.get(name) ?? null,
    basicOnly: basicOnlyHeadings.has(name),
    contentStart: delimiter < 0 ? line.length : prefix + delimiter + 1,
  };
}

function referenceBoundary(line: string) {
  const name = compact(line);
  if (/参考文献|对比文件|参考专利/.test(name)) return true;
  if (/本发明|本申请/.test(name)) return false;
}

/** 按原文位置标记参考资料，避免模型补提时把对比文件中的方案认作用户原文。 */
export function materialReferenceRanges(text: string) {
  const ranges: Array<{ start: number; end: number }> = [];
  if (!/参考文献|对比文件|参考专利/.test(compact(text))) return ranges;
  let start: number | undefined;
  let offset = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const reference = heading(line.trimEnd()) ? referenceBoundary(line) : undefined;
    if (reference) start ??= offset;
    else if (reference === false && start !== undefined) {
      ranges.push({ start, end: offset });
      start = undefined;
    }
    offset += line.length;
  }
  if (start !== undefined) ranges.push({ start, end: text.length });
  return ranges;
}

export function isMaterialHeading(text: string): boolean {
  return heading(text) !== null;
}

/** 这里只确认有可提取的正文，是否足以支撑后续撰写由完整度评估判断。 */
export function hasSolutionMaterial(text: string) {
  return text.split(/\r?\n/).some(line => {
    const parsed = heading(line);
    const body = parsed ? line.slice(parsed.contentStart) : line;
    return !isMaterialPlaceholder(body) && inspectSolutionInput(body).ready;
  });
}

/** 按标题截取来源中的连续片段，正文中的符号、换行、参数和步骤不做改写。 */
export function extractDisclosureSections(state: DisclosureState): ModelResult {
  const quotes: Partial<Record<SectionKey, Quotes>> = {};
  const issues: ModelResult["issues"] = [];
  for (const source of state.sources
    .filter((item) => /\.(?:doc|docx|pdf)$/i.test(item.label))
    .slice(-1)) {
    const specification = /\.pdf$/i.test(source.label) ? patentSpecificationSections(source.text) : null;
    if (specification) {
      for (const [section, excerpts] of Object.entries(specification)) {
        if (excerpts?.length) quotes[section as SectionKey] = excerpts.map(quote => ({ sourceId: source.id, quote }));
      }
      continue;
    }
    // 只处理上传文件，编辑来源和系统生成的章节来源不能被重新当作材料。
    let current: SectionKey | null = null;
    let start = 0;
    let reference = false;
    const notes = materialNoteRanges(source.text);
    const flush = (end: number) => {
      if (!current || reference) return;
      let position = start;
      for (const note of notes.filter((item) => item.end > start && item.start < end)) {
        const quote = source.text.slice(position, Math.max(position, note.start)).trim();
        if (quote && !isMaterialPlaceholder(quote)) (quotes[current] ??= []).push({ sourceId: source.id, quote });
        position = Math.max(position, note.end);
      }
      const quote = source.text.slice(position, end).trim();
      if (quote && !isMaterialPlaceholder(quote)) (quotes[current] ??= []).push({ sourceId: source.id, quote });
    };
    let offset = 0;
    for (const line of source.text.split(/(?<=\n)/)) {
      const found = heading(line.replace(/[\r\n]+$/, ""));
      if (
        found &&
        (!found.basicOnly ||
          (current &&
            [
              "inventionName",
              "contactPerson",
              "applicationType",
              "technicalField",
            ].includes(current)))
      ) {
        flush(offset);
        reference = referenceBoundary(line) ?? reference;
        current = found.section;
        start = offset + found.contentStart;
      }
      offset += line.length;
    }
    flush(source.text.length);
  }
  const patches: ModelResult["patches"] = [];
  let technicalSolutionQuotes: Quotes = [];
  for (const [key, allQuotes] of Object.entries(quotes)) {
    const section = key as SectionKey;
    let sourceQuotes =
      section === "inventionName" ? allQuotes.slice(0, 1) : allQuotes;
    if(sourceQuotes.length>40) {
      const merged:Quotes=[];
      for(const item of sourceQuotes) {
        const previous=merged.at(-1);
        const source=state.sources.find(source=>source.id===item.sourceId);
        const start=previous && previous.sourceId===item.sourceId && source ? source.text.indexOf(previous.quote) : -1;
        const end=start<0?-1:start+previous!.quote.length;
        const next=end>=0?source!.text.indexOf(item.quote,end):-1;
        const gap=next>=0?source!.text.slice(end,next):'';
        // 相邻编号段落可合为一段可回查原文，不能因为引文条数多就丢弃整个长章节。
        if(previous && next>=0 && /^\s*(?:\[\d{4}\]\s*)?$/.test(gap) && previous.quote.length+gap.length+item.quote.length<=40000) previous.quote+=gap+item.quote;
        else merged.push({...item});
      }
      sourceQuotes=merged;
    }
    const content = resolveTechnicalSolutionQuotes(state, sourceQuotes);
    if (
      !content ||
      !sectionsSchema.shape[section].safeParse(content).success ||
      sourceQuotes.length > 40
    ) {
      issues.push({
        section,
        severity: "warning",
        message:
          "材料中的本章节超过长度限制或格式不完整，请拆分材料或核对原文。",
      });
      continue;
    }
    if (!isCleanExtractedBasicInfo(section, content)) {
      issues.push({
        section,
        severity: "warning",
        message: "附件基本信息的栏目边界不明确，未自动填入混杂内容，请核对。",
      });
      continue;
    }
    if (section === "technicalSolution") {
      if (hasSolutionMaterial(content) || tablePlacementsForQuotes(state, section, sourceQuotes).length)
        technicalSolutionQuotes = sourceQuotes;
    } else
      patches.push({
        section,
        content,
        sourceQuotes,
        reason: "按上传材料的章节标题提取原文",
      });
  }
  return {
    facts: [],
    questions: [],
    issues,
    patches,
    technicalSolutionQuotes,
    reply: "已按章节提取材料原文，请核对。",
  };
}

/** 仅容忍引文中排版空白的差异，返回来源中的原始片段；不修正数字、符号或措辞。 */
export function alignMaterialQuotes(
  state: DisclosureState,
  quotes: Quotes = [],
): Quotes {
  const aligned: Quotes = [];
  for (const item of quotes) {
    const source = state.sources.find((source) => source.id === item.sourceId);
    if (!source || !item.quote.trim()) return [];
    if (source.text.includes(item.quote)) {
      aligned.push(item);
      continue;
    }
    const positions: number[] = [];
    let text = "";
    for (let index = 0; index < source.text.length; index++) {
      if (/\s/.test(source.text[index])) continue;
      text += source.text[index];
      positions.push(index);
    }
    const wanted = compact(item.quote);
    const start = text.indexOf(wanted);
    if (start < 0) return [];
    aligned.push({
      sourceId: item.sourceId,
      quote: source.text.slice(
        positions[start],
        positions[start + wanted.length - 1] + 1,
      ),
    });
  }
  return resolveTechnicalSolutionQuotes(state, aligned) ? aligned : [];
}
