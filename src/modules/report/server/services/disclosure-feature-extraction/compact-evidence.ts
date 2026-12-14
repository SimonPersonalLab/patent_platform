type Reference = { sourceId: string; quote: string };
type Unit = { id: string; references: Reference[] };
type Evidence = { id: string; sourceId: string; text: string };
/** 同一来源只发送一次编号；逐句原文和全局证据编号保持不变，不摘要、不去重。 */
export function compactEvidenceCatalog(catalog: Evidence[]) {
  const sources: string[] = [];
  const sourceIndices = new Map<string, number>();
  const sentences: Array<[string, number, string]> = [];
  for (const entry of catalog) {
    let index = sourceIndices.get(entry.sourceId);
    if (index === undefined) {
      index = sources.length;
      sources.push(entry.sourceId);
      sourceIndices.set(entry.sourceId, index);
    }
    sentences.push([entry.id, index, entry.text]);
  }
  return { sources, sentences };
}
export function evidenceCatalog(blocks: Array<{ id: string; text: string }>) {
  return blocks.flatMap(block => (block.text.match(/[^。！？\n]+[。！？]?/gu) || []).filter(text => text.trim())
    .map(text => ({ sourceId: block.id, text }))).map((item, index) => ({ id: `E${index + 1}`, ...item }));
}
/** 一次构建索引，供同一阶段的全部单元、特征及关系复用。 */
export function createEvidenceResolver(catalog: ReturnType<typeof evidenceCatalog>) {
  const entries = new Map(catalog.map(entry => [entry.id, entry]));
  return (references: unknown): Reference[] => {
    if (!Array.isArray(references)) return [];
    return references.flatMap(ref => {
      if (typeof ref === "string") {
        const entry = entries.get(ref);
        return entry ? [{ sourceId: entry.sourceId, quote: entry.text }] : [];
      }
      if (!ref || typeof ref !== "object") return [];
      if (typeof ref.sourceId === "string" && typeof ref.quote === "string" && ref.quote.trim()) return [{ sourceId: ref.sourceId, quote: ref.quote }];
      const entry = entries.get(ref.referenceId || ref.sourceId);
      return entry ? [{ sourceId: entry.sourceId, quote: entry.text }] : [];
    });
  };
}
export function resolveEvidence(references: unknown, catalog: ReturnType<typeof evidenceCatalog>): Reference[] {
  return createEvidenceResolver(catalog)(references);
}
export function hydrateFeatureEvidence<T>(value: T, units: Unit[], catalog: ReturnType<typeof evidenceCatalog>): T {
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root?.features)) return value;
  const resolve = createEvidenceResolver(catalog);
  const normalized = (text: string) => text.normalize("NFKC").replace(/\s/g, "").toLowerCase();
  const sourceTexts = new Map<string, string>();
  for (const entry of catalog) sourceTexts.set(entry.sourceId, (sourceTexts.get(entry.sourceId) || "") + normalized(entry.text));
  const hydrateReferences = (refs: unknown[]) => refs.flatMap(ref => {
    const resolved = resolve([ref]);
    return resolved.length ? resolved : [ref];
  });
  return { ...root, features: root.features.map(raw => {
    if (!raw || typeof raw !== "object") return raw;
    if (raw.references !== undefined && !Array.isArray(raw.references)) return raw;
    const inherited = units.filter(unit => Array.isArray(raw.unitIds) && raw.unitIds.includes(unit.id)).flatMap(unit => unit.references);
    const explicit = Array.isArray(raw.references) ? resolve(raw.references) : [];
    const explicitValid = Array.isArray(raw.references) && explicit.length === raw.references.length && explicit.every(ref => sourceTexts.get(ref.sourceId)?.includes(normalized(ref.quote)));
    const refs: unknown[] = Array.isArray(raw.references) && raw.references.length
      ? [...hydrateReferences(raw.references), ...(raw.hierarchyLevel === "L1" && explicitValid ? inherited : [])] : inherited;
    return { ...raw, references: [...new Map(refs.map(ref => {
      const record = ref as Record<string, unknown> | null;
      return [record && typeof record === "object" ? `${record.sourceId}\0${record.quote}\0${record.referenceId || ""}` : String(ref), ref];
    })).values()] };
  }), ...(Array.isArray(root.relations) ? { relations: root.relations.map(raw => {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.references)) return raw;
    return { ...raw, references: hydrateReferences(raw.references) };
  }) } : {}) } as T;
}
