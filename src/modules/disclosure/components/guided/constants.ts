import type { SectionKey } from "@/modules/disclosure/contracts";

/** 各章节输入长度上限，与服务端校验保持一致。 */
export const limits: Record<SectionKey, number> = {
  inventionName: 300,
  contactPerson: 300,
  applicationType: 100,
  technicalField: 2000,
  techBackground: 20000,
  technicalSolution: 40000,
  beneficialEffects: 15000,
  protectionPoints: 15000,
};

/** 以连续散文呈现、加载时需要重排版面的章节。 */
export const proseSections = [
  "technicalField",
  "techBackground",
  "beneficialEffects",
  "protectionPoints",
] as const;
