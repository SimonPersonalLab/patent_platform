import type { SectionKey } from "../contracts";

const publicationFooter = /^\s*[A-Z]{2}\s*\d{5,}[A-Z]\d?\s+(权利要求书|说明书(?:附图)?)\s+\d+\s*\/\s*\d+\s*页\s*$/im;
const numberedParagraph = /^\s*\[\d{4}\]\s*/;
const claimStart = /^\s*\d+[.．、]\s*(?=[\p{Script=Han}A-Za-z])/u;

const headings = new Map([
  ["技术领域", "technicalField"], ["背景技术", "techBackground"],
  ["实用新型内容", "overview"], ["发明内容", "overview"],
  ["有益效果", "beneficialEffects"], ["附图说明", "figures"],
  ["说明书附图", "figures"], ["附图标记说明", "figures"],
  ["具体实施方式", "implementation"], ["权利要求书", "protectionPoints"],
] as const);
type Region = NonNullable<ReturnType<typeof headings.get>>;

function heading(line: string): Region | undefined {
  return headings.get(line.replace(numberedParagraph, "").trim() as Parameters<typeof headings.get>[0]);
}

export function isPatentSpecification(text: string): boolean {
  return /^\s*技术领域\s*$/m.test(text) && /^\s*背景技术\s*$/m.test(text) &&
    /^\s*具体实施方式\s*$/m.test(text) && /^\s*\[\d{4}\]/m.test(text) &&
    (publicationFooter.test(text) || /^\s*(?:专利文献|权利要求书)\s*$/m.test(text));
}

/** 恢复编号段落的自然换行。只移除可辨认的专利页脚、页码和抽取器分隔符。 */
export function normalizePatentSpecification(text: string): string {
  if (!isPatentSpecification(text)) return text;
  // 逐页识别合并后的文本可能没有 pdf-parse 的 -- N of M -- 分隔符。
  // 每个专利页脚都是页面结束，不能把第一页页脚之后的整份正文一起裁掉。
  const separated=text.replace(new RegExp(publicationFooter.source,'gim'), '$&\n-- 0 of 0 --\n');
  const pages = separated.split(/^[\t ]*--\s*\d+\s+of\s+\d+\s*--[\t ]*$/gm);
  let previousPageType = "";
  const normalized = pages.map(page => {
    const footer = publicationFooter.exec(page);
    if (!footer) return /^\d+$/.test(page.trim()) ? "" : page.trim();
    const body = page.slice(0, footer.index).trim();
    const firstOfType = footer[1] !== previousPageType;
    previousPageType = footer[1];
    if (footer[1] === "权利要求书" && firstOfType && !/^权利要求书$/m.test(body)) return `权利要求书\n${body}`;
    if (footer[1] === "说明书附图") return `说明书附图\n${body}`;
    // 第一页说明书的文献标题属于版面信息，不能接到上一页的末项权利要求。
    return body.replace(/^[^\n]+\r?\n(?=[\t ]*技术领域[\t ]*\r?$)/m, "");
  }).join("\n");
  const lines: string[] = [];
  let paragraph = "";
  const flush = () => { if (paragraph) lines.push(paragraph); paragraph = ""; };
  let current: Region | undefined;
  for (const raw of normalized.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const region = heading(line);
    if (region) {
      flush();
      current = region;
      lines.push(line.replace(numberedParagraph, ""));
      continue;
    }
    if (numberedParagraph.test(line) || (current === "protectionPoints" && claimStart.test(line))) {
      flush();
      paragraph = line;
    } else if (paragraph) {
      // 连续英文单词保留空格，中文和被断行的部件编号直接续接。
      paragraph += /[A-Za-z]$/.test(paragraph) && /^[A-Za-z]/.test(line) ? ` ${line}` : line;
    } else lines.push(line);
  }
  flush();
  return lines.join("\n");
}

const effectIntro = /^(?:本(?:实用新型|发明)提供了.{0,150})?(?:其具备的)?(?:有益效果|优点)如下[：:]?$/;
const purposeOnly = /^本(?:实用新型|发明)提出[^。]{0,150}以解决[^。]*问题。$/;
const embodimentNotice = /^下面将结合本申请实施例中的附图[^。]*不是全部的实施例。(?:基于本申请中的实施例[^。]*保护范围。)?$/;
const scopeNotice = /^以上显示和描述了本(?:实用新型|发明)的基本原理[^。]*。本行业的技术人员应该了解[^。]*。本(?:实用新型|发明)要求保护范围由[^。]*界定。$/;

function redundantOverview(
  overview: string[],
  implementation: string[],
  markers: Map<string, string>,
): string[] {
  // 只在比较时忽略已在原文中明确对应的部件标号。数量、尺寸和其他数字仍参与比较。
  const componentPattern = markers.size
    ? new RegExp(`(${[...markers.keys()].sort((a, b) => b.length - a.length).join("|")})(\\d+)(?![\\d.])`, "g")
    : null;
  const clauses = (line: string) => {
    const text = line
      .replace(/^请(?:着重)?参阅图[\d～~—和、至图\s]+[，,]/, "")
      .replace(/^本(?:实用新型|发明)(?:通过以下技术方案予以实现[：:]|实施例提供)/, "");
    const comparable = componentPattern
      ? text.replace(componentPattern, (match, component: string, number: string) =>
        markers.get(component) === number ? component : match)
      : text;
    return comparable
      .replace(/所述/g, "")
      .split(/[，,；;。]/)
      .map(clause => clause.trim())
      .filter(Boolean);
  };
  // 整段概述的事实须全部在实施例结构段落中出现，才折叠此段。
  const processStart = implementation.findIndex(isWorkingProcess);
  const structure = processStart < 0 ? implementation : implementation.slice(0, processStart);
  const described = structure.map(line => clauses(line));
  return overview.filter(line => {
    const parts = clauses(line);
    return !parts.length || !described.some(paragraph => {
      // 同一结构段中，部件定义之间可以穿插用途说明。带条件或可选关系的句子仍须逐句保留。
      const standalone = (part: string) =>
        /(?:固定连接有|固定连通有|滑动连接|设置有|开设有)/.test(part) &&
        !/如果|^若|^当|在.{0,30}(?:时|下|中)|仅|可选|优选|可以|不能|不得/.test(part);
      const conditional = paragraph.some(clause => /如果|^若|^当|仅限|可选|优选/.test(clause));
      let position = 0;
      return parts.every(part => {
        if (paragraph[position] === part) {
          position++;
          return true;
        }
        if (!standalone(part) || conditional) return false;
        const next = paragraph.indexOf(part, position);
        if (next < 0) return false;
        position = next + 1;
        return true;
      });
    });
  });
}

export function isWorkingProcess(line: string): boolean {
  return /^(?:本(?:实用新型|发明)(?:在)?使用时|工作过程|工作原理|使用方法)\s*[：:]/.test(line);
}

/** 按说明书的章节边界抽取可定位的原文。实施例是技术方案主体，权利要求提供保护点依据。 */
export function patentSpecificationSections(text: string): Partial<Record<SectionKey, string[]>> | null {
  if (!isPatentSpecification(text) || publicationFooter.test(text)) return null;
  const buckets: Partial<Record<Region, string[]>> = {};
  let current: Region | undefined;
  let previous = "";
  let name = "";
  let readingMarkers = false;
  const markers = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(numberedParagraph, "");
    if (!line) continue;
    const region = heading(line);
    if (region) {
      current = region;
      readingMarkers = line === "附图标记说明";
    } else if (/^\(54\)\s*/.test(line)) name = line.replace(/^\(54\)\s*(?:(?:实用新型名称|发明名称)[：:]?\s*)?/, "");
    else if (!name && /^\(54\)\s*(?:实用新型名称|发明名称)?[：:]?$/.test(previous)) name = line;
    else if ((current === "overview" || current === "beneficialEffects") && effectIntro.test(line)) current = "beneficialEffects";
    else if (readingMarkers) {
      for (const [, number, component] of line.matchAll(/(?:^|[；;，,])\s*(\d+)\s*[、.．]\s*([\p{Script=Han}]+)(?=[；;，,。]|$)/gu))
        markers.set(component, number);
    } else if (current === "overview" && purposeOnly.test(line)) continue;
    else if (current === "implementation" && (embodimentNotice.test(line) || scopeNotice.test(line))) continue;
    else if (current && current !== "figures")
      (buckets[current] ??= []).push(line);
    previous = line;
  }
  const unique = (lines: string[] = [], seen = new Set<string>()) => lines.filter(line => {
    const normalized = line.replace(/\s+/g, " ");
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
  const effects = unique(buckets.beneficialEffects);
  const seenSolution = new Set<string>();
  const implementation = unique(buckets.implementation, seenSolution);
  const overview = redundantOverview(unique(buckets.overview, seenSolution), implementation, markers);
  // 保留实施例和概述中的独有结构。完全重复的段落只进入一次；原文次序保持可回查。
  const selected = new Set([...implementation, ...overview]);
  const technicalSolution = text.split(/\r?\n/).map(line => line.trim().replace(numberedParagraph, "")).filter(line => selected.delete(line));
  const applicationType = /^\(12\)\s*实用新型专利/m.test(text) ? "实用新型" : /^\(12\)\s*发明专利/m.test(text) ? "发明" : "";
  return {
    inventionName: name ? [name] : [], applicationType: applicationType ? [applicationType] : [],
    technicalField: buckets.technicalField, techBackground: buckets.techBackground,
    technicalSolution, beneficialEffects: effects,
    protectionPoints: buckets.protectionPoints?.filter(line => claimStart.test(line)),
  };
}
