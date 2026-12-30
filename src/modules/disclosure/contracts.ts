import { z } from "zod";

export const MAX_DISCLOSURE_IMAGES = 50;
// 每张图最多有 20 条图文问题，加上格式和图名提示。
export const MAX_DISCLOSURE_ISSUES = 100 + 22 * MAX_DISCLOSURE_IMAGES;

export const sectionKeys = [
  "inventionName",
  "contactPerson",
  "applicationType",
  "technicalField",
  "techBackground",
  "technicalSolution",
  "beneficialEffects",
  "protectionPoints",
] as const;
export const sectionKeySchema = z.enum(sectionKeys);
export type SectionKey = z.infer<typeof sectionKeySchema>;
export const materialTargets = [...sectionKeys, "images"] as const;
export type MaterialTarget = (typeof materialTargets)[number];
export const materialTargetsSchema = z.array(z.enum(materialTargets))
  .min(1).max(materialTargets.length)
  .refine(targets => new Set(targets).size === targets.length);
export const sectionLabels: Record<SectionKey, string> = {
  inventionName: "发明名称",
  contactPerson: "联系人",
  applicationType: "申请类型",
  technicalField: "技术领域",
  techBackground: "技术背景与问题",
  technicalSolution: "技术方案与实施方式",
  beneficialEffects: "有益效果",
  protectionPoints: "技术关键点和欲保护点",
};
export const sectionsSchema = z.object({
  inventionName: z.string().max(300),
  contactPerson: z.string().max(300),
  applicationType: z.enum(["", "发明", "实用新型"]),
  technicalField: z.string().max(2000),
  techBackground: z.string().max(20000),
  technicalSolution: z.string().max(40000),
  beneficialEffects: z.string().max(15000),
  protectionPoints: z.string().max(15000),
});
const tableColor = z.string().regex(/^[0-9A-Fa-f]{6}$/);
const tableBorderSchema = z.object({
  color: tableColor,
  size: z.number().int().min(0).max(96),
  style: z.enum(["single", "double", "dashed", "dotted", "nil"]),
});
export const disclosureTableSchema = z.object({
  id: z.string().uuid(),
  qualification: z.string().max(1000).optional(),
  columns: z.array(z.number().int().nonnegative().max(100000)).max(100).optional(),
  borders: z.object({
    top: tableBorderSchema.optional(), right: tableBorderSchema.optional(),
    bottom: tableBorderSchema.optional(), left: tableBorderSchema.optional(),
    insideH: tableBorderSchema.optional(), insideV: tableBorderSchema.optional(),
  }).optional(),
  rows: z.array(z.object({
    header: z.boolean().optional(),
    height: z.number().int().positive().max(100000).optional(),
    cells: z.array(z.object({
      column: z.number().int().min(1).max(100),
      columnSpan: z.number().int().min(1).max(100),
      rowSpan: z.number().int().min(1).max(2000),
      fill: tableColor.optional(),
      vertical: z.enum(["top", "center", "bottom"]).optional(),
      borders: z.object({
        top: tableBorderSchema.optional(), right: tableBorderSchema.optional(),
        bottom: tableBorderSchema.optional(), left: tableBorderSchema.optional(),
      }).optional(),
      paragraphs: z.array(z.object({
        align: z.enum(["left", "center", "right", "justify"]).optional(),
        runs: z.array(z.object({
          text: z.string().max(40000),
          font: z.string().max(128).optional(),
          size: z.number().int().positive().max(200).optional(),
          color: tableColor.optional(),
          bold: z.boolean().optional(),
          italic: z.boolean().optional(),
          underline: z.boolean().optional(),
          script: z.enum(["superscript", "subscript"]).optional(),
        })).max(1000),
      })).max(200),
    })).max(100),
  })).max(2000),
});
export type DisclosureTable = z.infer<typeof disclosureTableSchema>;
export const clipboardRowsSchema = z.array(z.array(z.object({
  text: z.string().max(3000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/),
  rowSpan: z.number().int().min(1).max(200),
  columnSpan: z.number().int().min(1).max(30),
})).max(30)).min(1).max(200);
export type ClipboardRows = z.infer<typeof clipboardRowsSchema>;
export const sourceSchema = z.object({
  id: z.string(),
  label: z.string(),
  text: z.string().max(120000),
  tables: z.array(disclosureTableSchema).optional(),
});
export const factSchema = z.object({
  text: z.string().max(2000),
  sourceId: z.string(),
  quote: z.string().min(1).max(3000),
  category: z.enum(["问题", "技术手段", "实施方式", "效果依据", "基本信息"]),
});
export const issueSchema = z.object({
  section: sectionKeySchema,
  severity: z.enum(["error", "warning"]),
  message: z.string().max(2000),
});
export const solutionBlocksSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(100),
      content: z.string().max(40000),
    }),
  )
  .max(40)
  .superRefine((blocks, ctx) => {
    if (
      new Set(blocks.map((block) => block.id)).size !== blocks.length ||
      blocks.map((block) => block.content).join("\n").length > 40000
    )
      ctx.addIssue({
        code: "custom",
        message: "方案分栏编号重复或总字数超过限制",
      });
  });
export const keywordDefinitionsSchema = z
  .array(
    z.object({
      term: z.string().min(1).max(300),
      definition: z.string().max(3000),
    }),
  )
  .max(30);
export const writingStepSchema = z.number().int().min(0).max(4);
export const technicalSolutionQuotesSchema = z
  .array(
    z.object({
      sourceId: z.string(),
      quote: z.string().min(1).max(40000),
    }),
  )
  .max(40);
export const optimizationBasisSchema = z.object({
  reason: z.string().trim().min(1).max(400),
  source: z.enum(["draft", "technicalSolution"]),
  quote: z.string().trim().min(4).max(240),
  revisedQuote: z.string().trim().min(4).max(240),
});
export type OptimizationBasis = z.infer<typeof optimizationBasisSchema>;
export const patchSchema = z.object({
  section: sectionKeySchema,
  content: z.string().max(40000),
  reason: z.string().max(2000),
  needsReview: z.boolean().optional(),
  optimizationBasis: z.array(optimizationBasisSchema).max(5).optional(),
  optimizationReviewNotes: z.array(z.object({
    quote: z.string().trim().min(1).max(300),
    reason: z.string().trim().min(1).max(1000),
  })).max(10).optional(),
  solutionBlocks: solutionBlocksSchema.optional(),
  sourceQuotes: technicalSolutionQuotesSchema.optional(),
});
export const sectionImpactSchema = z.object({
  sourceSection: sectionKeySchema,
  affectedSection: sectionKeySchema,
  reason: z.string().max(1000),
  status: z.enum(["needs-review", "suggested"]),
});
export const imageReviewSchema = z.object({
  status: z.enum(["passed", "warning", "failed", "pending"]),
  summary: z.string().max(2000),
  detectedLabels: z.array(z.string().max(300)).max(30),
  issues: z.array(z.string().max(1000)).max(20),
});
export const figureTypeSchema = z.enum(["engineering", "flowchart", "unknown"]);
export const figureRequirementsSchema = z.array(z.object({
  type: z.enum(["engineering", "flowchart"]),
  quote: z.string().trim().min(4).max(300),
})).max(2);
export const solutionCompletenessSchema = z.object({
  level: z.enum(["vague", "partial", "complete"]),
  reason: z.string().trim().min(1).max(300),
  missingItems: z.array(z.string().trim().min(1).max(200)).max(5),
}).refine(({ level, missingItems }) => (level === "complete") === (missingItems.length === 0));
export type SolutionCompleteness = z.infer<typeof solutionCompletenessSchema>;
const chapterReviewSchema = z.union([
  z.object({ completeness: solutionCompletenessSchema }),
  z.object({ error: z.string().min(1).max(1000), retryable: z.boolean().optional() }),
]);
export type ChapterReview = z.infer<typeof chapterReviewSchema>;
const backgroundProblemDetectionSchema = z.object({
  text: sectionsSchema.shape.techBackground,
  issues: z.array(z.string().max(2000)).max(12),
});
export const patentRecordSchema = z.object({
  id: z.string().max(200),
  docNumber: z.string().max(200),
  kind: z.string().max(50),
  title: z.string().max(2000),
  abstract: z.string().max(12000),
  pubDate: z.string().max(50),
  applicant: z.string().max(2000),
  ipcCodes: z.array(z.string().max(100)).max(50),
});
export const patentSearchSchema = z.object({
  id: z.string().uuid(),
  keywords: z.array(z.string().min(1).max(100)).min(1).max(8),
  total: z.number().int().nonnegative(),
  items: z.array(patentRecordSchema).max(20),
  searchedAt: z.string().datetime(),
});
export const patentInsightSchema = z.object({
  id: z.string().uuid(),
  searchId: z.string().uuid(),
  patentIds: z.array(z.string().max(200)).min(1).max(10),
  summary: z.string().max(4000),
  backgroundSuggestion: z.string().max(8000),
  differenceSuggestion: z.string().max(8000),
  limitations: z.array(z.string().max(1000)).max(8),
  createdAt: z.string().datetime(),
});
const imageCheckFields = {
  checkKey: z.string().length(64).optional(),
  checkStats: z.object({
    queueMs: z.number().int().nonnegative(),
    elapsedMs: z.number().int().nonnegative(),
    attempts: z.number().int().min(0).max(2),
    retryReason: z.string().max(120).optional(),
  }).optional(),
};
export const modelResultSchema = z.object({
  reply: z.string().max(6000),
  facts: z.array(factSchema).max(100),
  questions: z.array(z.string().max(1000)).max(3),
  patches: z.array(patchSchema).max(8),
  issues: z.array(issueSchema).max(40),
  figureRequirements: figureRequirementsSchema.optional(),
  solutionCompleteness: solutionCompletenessSchema.optional(),
  chapterReview: chapterReviewSchema.optional(),
  backgroundProblemDetection: backgroundProblemDetectionSchema.optional(),
  materialExtractionIssue: issueSchema.nullable().optional(),
  technicalSolutionQuotes: technicalSolutionQuotesSchema.optional(),
  keywords: keywordDefinitionsSchema.optional(),
  imageChecks: z
    .array(
      z.object({
        id: z.string().uuid(),
        detection: z.enum(["passed", "warning", "failed", "pending"]),
        ...imageCheckFields,
        imageType: figureTypeSchema.optional(),
        reason: z.string().max(2000),
        review: imageReviewSchema.optional(),
      }),
    )
    .max(MAX_DISCLOSURE_IMAGES)
    .optional(),
});
export const imageSchema = z.object({
  ...imageCheckFields,
  section: z.enum(["technicalSolution", "techBackground"]).optional(),
  sourceFigureNumber: z.number().int().positive().optional(),
  id: z.string().uuid(),
  name: z.string().max(200),
  caption: z.string().max(1000),
  textOffset: z.number().int().min(0).max(40000).optional(),
  detection: z.enum(["passed", "warning", "failed", "pending"]),
  imageType: figureTypeSchema.optional(),
  reason: z.string().max(2000),
  review: imageReviewSchema.optional(),
});
export const stateSchema = z.object({
  sections: sectionsSchema,
  writingStep: writingStepSchema.optional(),
  reviewedStep: writingStepSchema.optional(),
  writingFlowVersion: z.union([z.literal(2), z.literal(3)]).optional(),
  generatedSections: z.array(sectionKeySchema).max(8).optional(),
  solutionBlocks: solutionBlocksSchema.optional(),
  keywords: keywordDefinitionsSchema.optional(),
  solutionRevisionBase: z.string().max(40000).optional(),
  chapterRevisionBases: z.object({
    techBackground: z.string().max(20000).optional(),
    beneficialEffects: z.string().max(15000).optional(),
    protectionPoints: z.string().max(15000).optional(),
  }).optional(),
  optimizationUndo: z.record(sectionKeySchema, z.object({
    previousVersion: z.number().int().nonnegative(),
    acceptedText: z.string().max(40000),
    blockLayout: z.array(z.object({
      id: z.string().min(1).max(100),
      length: z.number().int().min(0).max(40000),
    })).max(40).optional(),
  })).optional(),
  technicalSolutionQuotes: technicalSolutionQuotesSchema.optional(),
  tablePlacements: z.array(z.object({
    section: sectionKeySchema,
    sourceId: z.string(),
    tableId: z.string().uuid(),
    textOffset: z.number().int().min(0).max(40000).optional(),
  })).optional(),
  sources: z.array(sourceSchema).max(150),
  facts: z.array(factSchema).max(150),
  questions: z.array(z.string()).max(3),
  issues: z.array(issueSchema).max(MAX_DISCLOSURE_ISSUES),
  problemDetection: z.object({
    issues: z.array(issueSchema).max(40),
    sections: sectionsSchema,
    tableIds: z.array(z.string().uuid()).optional(),
    figureRequirements: figureRequirementsSchema.optional(),
    completeness: solutionCompletenessSchema.optional(),
  }).optional(),
  // 复检失败时保留上次完整快照，防止刷新后误认为上次结果来自本轮。
  solutionDetectionFailure: z.string().max(2000).optional(),
  // 章节生成前的评估不替换用户主动检测的问题、引文和附图要求。
  chapterReview: z.object({
    text: sectionsSchema.shape.technicalSolution,
    tableIds: z.array(z.string().uuid()),
    result: chapterReviewSchema,
  }).optional(),
  backgroundProblemDetection: backgroundProblemDetectionSchema.optional(),
  materialExtractionIssue: issueSchema.nullable().optional(),
  suggestions: z.array(patchSchema).max(8).default([]),
  lockedSections: z.array(sectionKeySchema).max(8),
  images: z.array(imageSchema).max(MAX_DISCLOSURE_IMAGES),
  sectionImpacts: z.array(sectionImpactSchema).max(40).default([]),
  patentSearches: z.array(patentSearchSchema).max(5).default([]),
  patentInsights: z.array(patentInsightSchema).max(10).default([]),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string(),
        id: z.string(),
      }),
    )
    .max(300),
  stage: z.enum(["collecting", "awaiting_input", "draft", "ready"]),
});
export type DisclosureState = z.infer<typeof stateSchema>;
export type ModelResult = z.infer<typeof modelResultSchema>;
export const commandSchema = z
  .object({
    operationId: z.string().uuid(),
    baseVersion: z.number().int().nonnegative(),
    action: z.enum([
      "message",
      "draft",
      "revise",
      "check",
      "check-solution",
      "edit",
      "accept",
      "undo-optimization",
      "dismiss-suggestion",
      "restore",
      "image",
      "remove-image",
      "paste-table",
      "remove-table",
      "check-images",
      "search-patents",
      "analyze-patents",
      "save-step",
      "generate-background",
      "generate-benefits",
      "optimize-solution",
      "explain-terms",
    ]),
    message: z.string().trim().max(20000).default(""),
    section: sectionKeySchema.optional(),
    content: z.string().max(40000).optional(),
    writingStep: writingStepSchema.optional(),
    sections: sectionsSchema.partial().optional(),
    solutionBlocks: solutionBlocksSchema.optional(),
    blockId: z.string().min(1).max(100).optional(),
    solutionScope: z.enum(["text", "all"]).optional(),
    keywords: keywordDefinitionsSchema.optional(),
    captions: z
      .array(z.object({ id: z.string().uuid(), caption: z.string().max(1000), textOffset: z.number().int().min(0).max(40000).optional() }))
      .max(MAX_DISCLOSURE_IMAGES)
      .optional(),
    restoreVersion: z.number().int().nonnegative().optional(),
    source: sourceSchema.optional(),
    image: imageSchema.optional(),
    images: z.array(imageSchema).max(MAX_DISCLOSURE_IMAGES).optional(),
    imageId: z.string().uuid().optional(),
    tableRows: clipboardRowsSchema.optional(),
    tableQualification: z.string().trim().max(1000).optional(),
    tableId: z.string().uuid().optional(),
    search: z
      .object({
        keywords: z.array(z.string().trim().min(1).max(100)).min(1).max(8),
        limit: z.number().int().min(1).max(20).default(10),
      })
      .optional(),
    searchId: z.string().uuid().optional(),
    patentIds: z.array(z.string().min(1).max(200)).min(1).max(10).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === "message" && !value.message && !value.source)
      ctx.addIssue({ code: "custom", message: "请输入方案或补充信息" });
    if (["edit", "accept", "revise", "undo-optimization", "dismiss-suggestion"].includes(value.action) && !value.section)
      ctx.addIssue({ code: "custom", message: "请选择章节" });
    if (value.action === "edit" && value.content === undefined)
      ctx.addIssue({ code: "custom", message: "缺少章节内容" });
    if (value.action === "revise" && !value.message)
      ctx.addIssue({ code: "custom", message: "请填写修改要求" });
    if (value.action === "restore" && value.restoreVersion === undefined)
      ctx.addIssue({ code: "custom", message: "请选择版本" });
    if (value.action === "image" && !value.image)
      ctx.addIssue({ code: "custom", message: "缺少图片" });
    if (value.action === "remove-image" && !value.imageId)
      ctx.addIssue({ code: "custom", message: "缺少图片编号" });
    if (value.action === "paste-table" || value.action === "remove-table") {
      if (!value.section || !["techBackground", "technicalSolution", "beneficialEffects", "protectionPoints"].includes(value.section))
        ctx.addIssue({ code: "custom", message: "请选择放置表格的正文章节" });
      if (value.action === "paste-table" ? !value.tableRows : !value.tableId)
        ctx.addIssue({ code: "custom", message: "缺少表格内容或编号" });
    }
    if (value.action === "search-patents" && !value.search)
      ctx.addIssue({ code: "custom", message: "请输入至少一个检索关键词" });
    if (
      value.action === "analyze-patents" &&
      (!value.searchId || !value.patentIds?.length)
    )
      ctx.addIssue({ code: "custom", message: "请选择需要分析的检索专利" });
  });
export type DisclosureCommand = z.infer<typeof commandSchema>;
export function initialState(): DisclosureState {
  return {
    writingFlowVersion: 3,
    writingStep: 0,
    sections: {
      inventionName: "",
      contactPerson: "",
      applicationType: "",
      technicalField: "",
      techBackground: "",
      technicalSolution: "",
      beneficialEffects: "",
      protectionPoints: "",
    },
    sources: [],
    facts: [],
    questions: [],
    issues: [],
    suggestions: [],
    lockedSections: [],
    images: [],
    sectionImpacts: [],
    patentSearches: [],
    patentInsights: [],
    messages: [],
    stage: "collecting",
  };
}
export interface DisclosureTask {
  id: string;
  conversationId: string;
  version: number;
  state: DisclosureState;
  status: "idle" | "running" | "failed";
  error: string | null;
  updatedAt: string;
  pending: (DisclosureCommand & {
    imageProgress?: Record<string, "running" | "done" | "reused" | "failed">;
  }) | null;
  lastOperationId: string | null;
}
