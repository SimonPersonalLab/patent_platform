import { createHash } from "node:crypto";
import type { FeatureExtractionOutput } from "./feature-output";

type Reference = { sourceId: string; quote: string };
type Block = { id: string; text: string };
export const normalizeExtractionText = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/[‐‑–—−]/g, "-");
export const extractionFingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function sourcePosition(references: Reference[], blocks: Block[]) {
  let best = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  for (const ref of references) {
    const block = blocks.findIndex(item => item.id === ref.sourceId);
    const offset = block < 0 ? -1 : normalizeExtractionText(blocks[block].text).indexOf(normalizeExtractionText(ref.quote));
    if (offset >= 0 && (block < best[0] || (block === best[0] && offset < best[1]))) best = [block, offset];
  }
  return best;
}
const comparePosition = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1];
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** 只规范排列；不以来源相同或文本相似为由合并技术机制。 */
export function orderTechnicalUnits<T extends { text: string; references: Reference[] }>(units: T[], blocks: Block[]): T[] {
  return [...units].sort((a, b) => comparePosition(sourcePosition(a.references, blocks), sourcePosition(b.references, blocks))
    || compareText(normalizeExtractionText(a.text), normalizeExtractionText(b.text)));
}

/** 在统一编号前按原文位置排列树，同时重映射父级、关系及替代分支。 */
export function orderFeatureExtraction(document: FeatureExtractionOutput, units: Array<{ id: string; references: Reference[] }>, blocks: Block[]): FeatureExtractionOutput {
  // 历史调用没有单元清单时保留其既有顺序，不能以标题字典序猜测原文归属。
  if (!units.length) return document;
  const position = (index: number): number[] => {
    const feature = document.features[index];
    const direct = sourcePosition(feature.references || [], blocks);
    if (direct[0] !== Number.MAX_SAFE_INTEGER) return direct;
    const inherited = sourcePosition(units.filter(unit => feature.unitIds?.includes(unit.id)).flatMap(unit => unit.references), blocks);
    if (inherited[0] !== Number.MAX_SAFE_INTEGER) return inherited;
    return sourcePosition(document.features.filter(child => child.parentIndex === index + 1).flatMap(child => child.references || []), blocks);
  };
  const compare = (a: number, b: number) => comparePosition(position(a), position(b))
    || a - b;
  const validParent = (index: number) => {
    const feature = document.features[index];
    return feature.hierarchyLevel === "L2" && feature.parentIndex && document.features[feature.parentIndex - 1]?.hierarchyLevel === "L1"
      ? feature.parentIndex - 1 : undefined;
  };
  const order: number[] = [];
  for (const index of document.features.map((_, i) => i).filter(i => validParent(i) === undefined).sort(compare)) {
    order.push(index);
    order.push(...document.features.map((_, i) => i).filter(i => validParent(i) === index).sort(compare));
  }
  const indexMap = new Map(order.map((old, index) => [old + 1, index + 1]));
  const unitOrder = new Map(units.map((unit, i) => [unit.id, i]));
  return {
    ...document,
    features: order.map(index => {
      const feature = document.features[index];
      return { ...feature, parentIndex: feature.parentIndex ? indexMap.get(feature.parentIndex) : undefined,
        unitIds: [...(feature.unitIds || [])].sort((a, b) => (unitOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (unitOrder.get(b) ?? Number.MAX_SAFE_INTEGER) || compareText(a, b)) };
    }),
    relations: document.relations?.map(relation => ({ ...relation, from: indexMap.get(relation.from)!, to: indexMap.get(relation.to)! })),
    alternatives: document.alternatives?.map(branch => branch.map(index => indexMap.get(index)!)),
  };
}
