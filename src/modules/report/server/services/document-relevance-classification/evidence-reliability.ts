import { traceableClassificationQuote, type ClassificationReference } from "../../../domain/classification-policy";

type Row = Record<string, any>;
const records = (value: unknown): Row[] => Array.isArray(value) ? value.filter(v => v && typeof v === "object" && !Array.isArray(v)) : [];
const quoted = (row: Row) => ["EXPLICIT", "IMPLICIT_DIRECT", "PARTIAL"].includes(row.disclosureStatus);
const statuses = new Set(["EXPLICIT", "IMPLICIT_DIRECT", "PARTIAL", "NOT_FOUND", "UNCERTAIN", "CONFLICT"]);
const sourceTypes = new Set(["claims", "description", "drawings"]);
export const documentEvidenceBlockSize = 300;

export const semanticDisclosurePolicy = `【按技术语义核查，不按字面关键词匹配】
先将目标理解为技术对象、动作/功能、对象之间的关系及必要条件，再检索同义词、简称与全称、中英文对应、部件不同命名和主被动表述。同一技术含义的不同措辞不属于未找到。
原文直接描述了相同技术内容，即使措辞不同，可标EXPLICIT；由上下文可直接且无疑义地推出完整内容时标IMPLICIT_DIRECT。仅功能相似而实现手段或必要限制不同，不能自动当作完整公开。
已找到相同或相关技术对象、部分机制或功能，但缺少目标的关系、条件或参数时标PARTIAL，并选择实际支持部分内容的原文编号；技术含义是否对应仍有疑问时标UNCERTAIN。只有全文及上下文中均没有实质对应依据才标NOT_FOUND，不能因没有出现目标原词就标NOT_FOUND。一般同领域词或普通部件名的偶然重合不算实质对应。
输出前在本次请求内复查每个NOT_FOUND：是否漏查同义/近义、简称或跨相邻片段的解释；有实质部分对应则改PARTIAL，有含义不确定的对应则改UNCERTAIN。不得为了降低NOT_FOUND数量而编造证据或升级完整公开。`;

function validQuote(reference: ClassificationReference, quote: unknown): boolean {
  const row = quote as Row | undefined;
  return typeof row?.evidenceText === "string" && sourceTypes.has(row.sourceType) &&
    traceableClassificationQuote(reference, row as Parameters<typeof traceableClassificationQuote>[1]);
}

function normalizedEvidenceIds(value: unknown): unknown[] {
  return (typeof value === "string" ? [value] : Array.isArray(value) ? value : [])
    .map(id => typeof id === "string" ? id.trim() : id);
}

function citationFailureReason(reference: ClassificationReference, row: Row) {
  if ("evidenceIds" in row) {
    const ids = normalizedEvidenceIds(row.evidenceIds);
    if (!ids.length) return "未返回原文片段编号";
    if (ids.length !== new Set(ids).size) return "原文片段编号重复";
    const blocks = new Map(evidenceBlocks([reference], documentEvidenceBlockSize).map(block => [block.id, block]));
    const selected: Block[] = [];
    for (const id of ids) {
      if (typeof id !== "string") return "原文片段编号格式错误";
      if (!id.startsWith(`E${reference.id}:`)) return "编号不属于当前文献或不是输入提供的编号";
      const block = blocks.get(id);
      if (!block) return "编号未在当前文献原文片段中找到";
      selected.push(block);
    }
    if (new Set(selected.map(block => block.sourceType)).size > 1) return "完整披露引用跨越不同来源，需分别核查或改为部分披露";
    selected.sort((a, b) => a.start - b.start);
    if (selected.some((block, index) => index > 0 && selected[index - 1].end !== block.start))
      return "完整披露引用片段不连续，需核查中间上下文或改为部分披露";
    return "编号对应片段未能恢复有效原文";
  }
  if (!sourceTypes.has(row.sourceType)) return "引用来源字段缺失或无效";
  if (!reference[row.sourceType as "claims" | "description" | "drawings"]?.trim()) return "对应来源没有可用原文，请检查全文获取或文件解析";
  if (typeof row.evidenceText !== "string" || !row.evidenceText.trim()) return "未返回原文引文";
  return "引文与指定来源不匹配，可能经过改写或拼接";
}

export function evidenceProblems(raw: unknown, references: ClassificationReference[], featureIds: string[], relationIds: string[]) {
  const documents = records((raw as Row)?.documents);
  return references.flatMap(reference => {
    const matches = documents.filter(d => d.id === reference.id);
    const document = matches.length === 1 ? matches[0] : undefined;
    const issues: Array<{ kind: "特征" | "关系"; id: string; reason: string }> = [];
    const invalid = (field: string, key: string, kind: "特征" | "关系", expected: string[]) => expected.filter(id => {
      const rows = records(document?.[field]).filter(r => r[key] === id);
      const row = rows[0];
      let reason = "";
      if (!rows.length) reason = "缺少比对结果";
      else if (rows.length > 1) reason = "返回了重复比对结果";
      else if (!statuses.has(row.disclosureStatus)) reason = "公开状态无效";
      else if (quoted(row) && !validQuote(reference, row)) reason = `原文引用无法核验：${citationFailureReason(reference, row)}`;
      else if (row.supplementalEvidence !== undefined && (row.disclosureStatus !== "PARTIAL" ||
        !Array.isArray(row.supplementalEvidence) || row.supplementalEvidence.some((quote: unknown) => !validQuote(reference, quote))))
        reason = "补充原文引用无法核验";
      if (reason) issues.push({ kind, id, reason });
      return Boolean(reason);
    });
    const features = invalid("disclosures", "featureId", "特征", featureIds);
    const relations = invalid("relationDisclosures", "relationId", "关系", relationIds);
    return !document || issues.length ? [{ documentId: reference.id, missingDocument: !document, featureIds: features, relationIds: relations, issues }] : [];
  });
}

/** 片段始终由程序从实际来源切出，模型只能选择编号，不能生成引用正文。 */
export function evidenceBlocks(references: ClassificationReference[], size = 900) {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("原文片段大小必须为正整数");
  return references.flatMap(reference => (["claims", "description", "drawings"] as const).flatMap(sourceType => {
    const text = reference[sourceType];
    const blocks = [];
    for (let start = 0; start < text.length; start += size)
      blocks.push({ id: `E${reference.id}:${sourceType}:${start}`, documentId: reference.id, sourceType, start, end: Math.min(start + size, text.length), text: text.slice(start, start + size) });
    return blocks;
  }));
}

type Block = ReturnType<typeof evidenceBlocks>[number];

function resolveEvidenceIds(row: Row, reference: ClassificationReference, blocks: ReadonlyMap<string, Block>, allowSeparatePartial: boolean) {
  const ids = normalizedEvidenceIds(row.evidenceIds);
  if (!ids.length || ids.length !== new Set(ids).size) return undefined;
  const spans: Block[] = [];
  for (const id of ids) {
    const block = typeof id === "string" ? blocks.get(id) : undefined;
    if (!block || block.documentId !== reference.id) return undefined;
    spans.push(block);
  }
  spans.sort((a, b) => a.sourceType.localeCompare(b.sourceType) || a.start - b.start);
  const excerpts: Array<{ sourceType: Block["sourceType"]; evidenceText: string }> = [];
  for (let index = 0; index < spans.length;) {
    const first = spans[index++];
    let end = first.end;
    while (index < spans.length && spans[index].sourceType === first.sourceType && spans[index].start === end) {
      end = spans[index++].end;
    }
    const evidenceText = reference[first.sourceType].slice(first.start, end);
    if (!evidenceText.trim()) return undefined;
    excerpts.push({ sourceType: first.sourceType, evidenceText });
  }
  // 部分披露允许分开保留原文，不把不同段落拼成一段或据此升级为完整披露。
  if (excerpts.length > 1 && !(allowSeparatePartial && row.disclosureStatus === "PARTIAL")) return undefined;
  const [primary, ...supplementalEvidence] = excerpts;
  return { ...primary, supplementalEvidence: supplementalEvidence.length ? supplementalEvidence : undefined };
}

/** 首轮也使用真实片段编号。显式给出无效编号时不能退回模型自造的引用。 */
export function hydrateEvidence(raw: unknown, references: ClassificationReference[], blocks = evidenceBlocks(references, documentEvidenceBlockSize)): any {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Row : {};
  const byId = new Map(blocks.map(block => [block.id, block]));
  const sources = new Map(references.map(reference => [reference.id, reference]));
  const quote = (row: Row, documentId: string, allowSeparatePartial = false) => {
    // 兼容既有原文响应。补充引文只接收程序从编号还原的内容。
    if (!("evidenceIds" in row)) return { ...row, supplementalEvidence: undefined };
    const reference = sources.get(documentId);
    const resolved = reference && resolveEvidenceIds(row, reference, byId, allowSeparatePartial);
    return { ...row, ...(resolved || { sourceType: undefined, evidenceText: "", supplementalEvidence: undefined }) };
  };
  return { ...root, documents: records(root.documents).map(d => ({ ...d,
    disclosures: records(d.disclosures).map(r => quote(r, d.id, true)),
    relationDisclosures: records(d.relationDisclosures).map(r => quote(r, d.id, true)),
    backgroundEvidence: records(d.backgroundEvidence).map(r => quote(r, d.id)),
  })), combinations: records(root.combinations).map(c => ({ ...c,
    motivationEvidence: records(c.motivationEvidence).map(r => quote(r, r.documentId)),
    relationDisclosures: records(c.relationDisclosures).map(r => quote(r, r.documentId)),
  })) };
}

/** B/C 共享引用字典，重复引用仅传一次正文；不减少证据内容。 */
export function compactEvidenceForModel(value: unknown) {
  const quotes: string[] = [], ids = new Map<string, number>();
  const visit = (item: any): any => {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== "object") return item;
    return Object.fromEntries(Object.entries(item).filter(([key]) => key !== "evidenceIds").map(([key, field]) => {
      if (key !== "evidenceText" || typeof field !== "string" || !field) return [key, visit(field)];
      if (!ids.has(field)) { ids.set(field, quotes.length); quotes.push(field); }
      return ["quoteId", `Q${ids.get(field)}`];
    }));
  };
  const facts = visit(value);
  return { facts, quotes: quotes.map((text, i) => ({ id: `Q${i}`, text })) };
}

export function mergeEvidenceRepair(raw: unknown, patch: unknown, problems: ReturnType<typeof evidenceProblems>, references: ClassificationReference[], blocks: ReturnType<typeof evidenceBlocks>) {
  const root: Row = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const patches = records((patch as Row)?.documents);
  const originalDocuments = records(root.documents);
  const byId = new Map(blocks.map(block => [block.id, block]));
  const documents = references.map(reference => {
    const problem = problems.find(p => p.documentId === reference.id);
    const original = originalDocuments.find(d => d.id === reference.id);
    if (!problem) return original;
    const matches = patches.filter(d => d.id === reference.id);
    if (matches.length !== 1) return original;
    const replacement = matches[0];
    const mergeRows = (field: string, key: string, invalidIds: string[]) => {
      const kept = records(original?.[field]).filter(r => !invalidIds.includes(r[key]));
      for (const id of invalidIds) {
        const rows = records(replacement[field]).filter(r => r[key] === id);
        if (rows.length !== 1 || !statuses.has(rows[0].disclosureStatus)) {
          kept.push(...records(original?.[field]).filter(r => r[key] === id)); continue;
        }
        const item = rows[0];
        if (!quoted(item)) { kept.push({ [key]: id, disclosureStatus: item.disclosureStatus, evidenceText: "" }); continue; }
        const resolved = resolveEvidenceIds(item, reference, byId, true);
        if (!resolved) {
          kept.push(...records(original?.[field]).filter(r => r[key] === id)); continue;
        }
        kept.push({ [key]: id, disclosureStatus: item.disclosureStatus, ...resolved });
      }
      return kept;
    };
    return { ...(original || { id: reference.id, confidence: "低", materiallyRelevant: false, sameCoherentSolution: false, relationshipsPreserved: false, sequencePreserved: false, parameterLimitsPreserved: false, reviewNote: "首次证据结构缺失，已局部恢复，技术含义须由分类及复核阶段确认。" }),
      disclosures: mergeRows("disclosures", "featureId", problem.featureIds),
      relationDisclosures: mergeRows("relationDisclosures", "relationId", problem.relationIds) };
  }).filter(Boolean);
  return { ...root, documents };
}
