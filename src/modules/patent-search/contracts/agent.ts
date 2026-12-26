import { explorationSchema, scopeCodes } from "@/modules/patent-search/contracts/exploration";
import { formulaSetSchema } from "@/modules/patent-search/domain/formula-set";
import { z } from "zod";
import { parsePatentNumber } from "@/modules/patents/domain/patent-number";
import { parseKeywordExpression } from "@/modules/patent-search/domain/keyword-expression";
import { validateWorkbenchFormula } from "@/modules/patent-search/domain/formula";
import { normalizeInventionName } from "@/modules/disclosure/domain/material-basic-info";

const unspecified = (value: unknown) =>
  value === null ||
  (typeof value === "string" &&
    /^(none|null|undefined|无|不限)?$/i.test(value.trim()));

const dateField = (endOfYear: boolean) =>
  z.preprocess(
    (value) => {
      if (unspecified(value)) return undefined;
      if (typeof value !== "string") return value;
      const normalized = value.trim();
      if (
        /^(至今|现在|当前|today|present|至今|无|不限|当前日期)?$/i.test(
          normalized,
        )
      )
        return undefined;
      const year = normalized.match(/^(\d{4})(?:年)?$/);
      if (year) return `${year[1]}-${endOfYear ? "12-31" : "01-01"}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return normalized;
      return normalized;
    },
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须为 YYYY-MM-DD 或四位年份")
      .refine((value) => {
        const date = new Date(`${value}T00:00:00.000Z`);
        return (
          Number.isFinite(date.getTime()) &&
          date.toISOString().slice(0, 10) === value
        );
      }, "日期不存在")
      .optional(),
  );

const sortByField = z.preprocess(
  (value) => {
    if (unspecified(value)) return undefined;
    if (value === "date_desc" || value === "newest") return "pub_date_desc";
    if (value === "date_asc" || value === "oldest") return "pub_date_asc";
    return value;
  },
  z
    .enum(["pub_date_desc", "pub_date_asc", "relevance"])
    .default("pub_date_desc"),
);

const stringListField = (maxItems: number, maxLength: number) =>
  z.preprocess(
    (value) => {
      let items = value;
      if (typeof items === "string") {
        const normalized = items.trim();
        if (normalized.startsWith("[")) {
          try {
            const parsed = JSON.parse(normalized) as unknown;
            items = parsed;
          } catch {
            return value;
          }
        } else {
          items = normalized.split(/[，、,;；\n\r]/);
        }
      }
      if (!Array.isArray(items)) return items;
      return [
        ...new Set(
          items
            .map((item) => (typeof item === "string" ? item.trim() : item))
            .filter((item) => item !== ""),
        ),
      ];
    },
    z.array(z.string().trim().min(1).max(maxLength)).max(maxItems),
  );

const optionalTextField = (maxLength: number) =>
  z.preprocess((value) => {
    if (unspecified(value)) return undefined;
    if (typeof value !== "string") return value;
    const normalized = value.trim();
    return /^(none|null|undefined|无|不限)?$/i.test(normalized)
      ? undefined
      : normalized;
  }, z.string().max(maxLength).optional());

/** 模型工具参数有时把数组再次编码成 JSON 字符串；只解码 JSON，不猜测布尔表达式。 */
export const searchKeywordGroupsSchema = z.preprocess(
  (value) => {
    if (unspecified(value)) return undefined;
    let groups = value;
    for (let depth = 0; depth < 3 && typeof groups === "string"; depth++) {
      if (unspecified(groups)) return undefined;
      try {
        groups = JSON.parse(groups.trim());
      } catch {
        return groups;
      }
    }
    return groups;
  },
  z
    .array(
      z
        .object({
          keywords: stringListField(15, 100).refine(
            (words) => words.length > 0,
            "分组关键词不能为空",
          ),
          operator: z.preprocess(
            (value) =>
              typeof value === "string" ? value.trim().toUpperCase() : value,
            z.enum(["AND", "OR"]),
          ),
        })
        .strict(),
      { invalid_type_error: "关键词分组必须为数组或有效的 JSON 数组" },
    )
    .max(15)
    .optional(),
);

const patentKindField = z.preprocess(
  (value) => {
    if (unspecified(value)) return undefined;
    if (typeof value !== "string") return value;
    const normalized = value.trim();
    if (/^(none|null|undefined|无|不限)?$/i.test(normalized)) return undefined;
    if (/^(u|ut|实用新型|utility\s*model)$/i.test(normalized)) return "U";
    if (/^(i|invention|发明|发明专利)$/i.test(normalized)) return "I";
    if (/^(a|发明公开|发明申请公开)$/i.test(normalized)) return "A";
    if (/^(b|发明授权|授权发明)$/i.test(normalized)) return "B";
    if (/^(s|外观设计|design)$/i.test(normalized)) return "S";
    return normalized.toUpperCase();
  },
  z.enum(["A", "B", "U", "S", "I"]).optional(),
);

export const searchStrategyFieldsSchema = z
  .object({
    topic: z.string().trim().min(1).max(300).transform(value => normalizeInventionName(value) || value),
    docNumber: optionalTextField(40)
      .transform((value) => value?.replace(/\s+/g, "").toUpperCase())
      .refine(
        (value) => !value || !!parsePatentNumber(value),
        "公开号格式不正确，请输入完整公开号（例如 CN107834116B）或纯数字",
      ),
    keywords: stringListField(15, 100).refine(
      (items) => items.every((item) => !/[%_\\]/.test(item)),
      {
        message: "关键词不能包含 SQL 通配符 %、_ 或反斜杠",
      },
    ),
    keywordMatch: z.enum(["any", "all"]).default("any"),
    keywordExpression: optionalTextField(1800)
      .describe(
        "人工编辑的关键词 AND/OR/NOT 布尔表达式；模型通常使用 keywords、keywordGroups、excludedKeywords 结构，不填此字段",
      ),
    excludedKeywords: stringListField(15, 100)
      .optional()
      .describe(
        "用户明确要求排除的词，命中标题或摘要的任一词即排除；不得放入 keywords 或 keywordGroups",
      ),
    searchScope: z
      .enum(["title_abstract", "title_abstract_claims", "all"])
      .optional(),
    ipcCodes: stringListField(10, 30)
      .default([])
      .transform((items) => [
        ...new Set(
          items.map((item) =>
            item
              .replace(/\s+/g, "")
              .replace(/\(\d{4}\.\d{2}\)$/, "")
              .toUpperCase(),
          ),
        ),
      ])
      .refine(
        (items) =>
          items.every((item) =>
            /^[A-HY](?:\d{2}(?:[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?)?)?$/.test(item),
          ),
        "IPC 格式不正确，例如 H02J、H02J7/00",
      ),
    applicant: optionalTextField(200).refine(
      (value) => !value || !/[%_\\]/.test(value),
      "申请人不能包含 SQL 通配符 %、_ 或反斜杠",
    ),
    dateFrom: dateField(false),
    dateTo: dateField(true),
    appDateFrom: dateField(false),
    appDateTo: dateField(true),
    kind: patentKindField,
    keywordGroups: searchKeywordGroupsSchema,
    sortBy: sortByField,
    limit: z.preprocess(
      (value) =>
        typeof value === "string" && /^\d+$/.test(value.trim())
          ? Number(value.trim())
          : value,
      z.number().int().min(1).max(50).default(20),
    ),
    explanation: z.string().trim().max(1000).default(""),
    warnings: z.array(z.string().max(2000)).max(20).optional(),
  })
  .strict();

// 绑定用户确认的原式及特征分支，供检索和结果归属共用。
export const formulaLabelsSchema = z.object({
  formula: z.string().max(2000),
  connector: z.enum(["OR", "AND"]).optional(),
  features: z.array(z.object({
    label: z.string().max(200), title: z.string().max(2000),
    // 未设置时沿用特征原名，null 表示仅从语义检索中删除，仍保留检索式分支。
    vectorText: z.string().max(2000).nullish(),
    formulaSet: formulaSetSchema.optional(),
    preferredIpc: z.array(z.string().regex(/^[A-HY](?:\d{2}(?:[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?)?)?$/)).max(10).optional(),
    formula: z.string().trim().min(1).max(2000).optional(),
    featureId: z.string().max(128).optional(),
  })).max(100),
});
export type FormulaLabels = z.infer<typeof formulaLabelsSchema>;

// 完整检索式只在人工确认时接受，避免改变生成模型使用的结构化输出。
const workbenchFields = searchStrategyFieldsSchema.extend({
  formula: z.string().trim().optional(),
  formulaLabels: formulaLabelsSchema.optional(),
  exploration: explorationSchema.optional(),
});
export type SearchStrategy = z.infer<typeof workbenchFields>;

const validateStrategy =
  (value: SearchStrategy, ctx: z.RefinementCtx) => {
    const options = value.exploration;
    if (options) {
      const codes = options.ipcPolicy === "off" ? [] : scopeCodes(options.ipc);
      const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["exploration"], message });
      if (codes.length > 10 || codes.some(code => !/^[A-HY](?:\d{2}(?:[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?)?)?$/.test(code)))
        issue("请填写最多 10 个有效的 IPC 前缀，例如 H02J、H02J7/00");
      if (options.mode !== "formula" && !options.semanticText.trim()) issue("请输入用于语义检索的技术方案");
      if (options.mode === "hybrid" && options.includeSolution && !options.solutionText?.trim())
        issue("请填写整体技术方案，或取消整体方案语义检索");
      if (options.mode === "semantic" && value.formula) issue("语义检索请使用独立的 IPC 范围和高级筛选");
      if (options.mode === "hybrid" && !value.formula && !(codes.length && options.ipcPolicy === "strict"))
        issue("混合检索需要检索式或严格限定的 IPC 范围");
      if (options.mode !== "formula" && value.docNumber) issue("精确查询公开号请切换到检索式检索");
      if (value.keywords.length || value.keywordExpression || value.keywordGroups?.length || value.excludedKeywords?.length || value.ipcCodes.length)
        issue("请使用检索式和独立的 IPC 范围填写条件");
    }
    if (value.formula !== undefined) {
      try {
        validateWorkbenchFormula(value.formula);
        if (value.keywords.length || value.keywordExpression || value.keywordGroups?.length ||
            value.excludedKeywords?.length || value.ipcCodes.length)
          throw new Error("检索式模式下请将关键词和分类号写入同一条检索式");
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["formula"],
          message: error instanceof Error ? error.message : "检索式无效",
        });
      }
    }
    if (value.keywordExpression) {
      try {
        const expression = parseKeywordExpression(value.keywordExpression);
        const selected = new Set(
          value.keywords.map((term) => term.toLocaleLowerCase()),
        );
        const positive = new Set(
          expression.keywords.map((term) => term.toLocaleLowerCase()),
        );
        if (
          selected.size !== positive.size ||
          [...positive].some((term) => !selected.has(term))
        )
          throw new Error("关键词词表必须与表达式中的正向词一致");
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["keywordExpression"],
          message: error instanceof Error ? error.message : "关键词表达式无效",
        });
      }
    }
    const excluded = new Set(
      (value.excludedKeywords || []).map((term) => term.toLocaleLowerCase()),
    );
    if (value.keywords.some((term) => excluded.has(term.toLocaleLowerCase())))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "同一关键词不能同时要求包含和排除，请调整关键词或排除关键词",
        path: ["excludedKeywords"],
      });
    if (
      value.formula === undefined &&
      !value.keywords.length &&
      !value.docNumber &&
      !value.ipcCodes.length &&
      !value.dateFrom &&
      !value.dateTo &&
      !value.appDateFrom &&
      !value.appDateTo &&
      !value.kind &&
      !value.applicant &&
      !(options && (options.mode !== "formula" || (options.ipcPolicy === "strict" && scopeCodes(options.ipc).length)))
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "至少需要提供公开号、关键词、IPC、申请人、日期或专利类型中的一项",
        path: ["keywords"],
      });
    if (value.dateFrom && value.dateTo && value.dateFrom > value.dateTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "起始日期不能晚于结束日期",
        path: ["dateFrom"],
      });
    }
    if (
      value.appDateFrom &&
      value.appDateTo &&
      value.appDateFrom > value.appDateTo
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "申请日起始日期不能晚于结束日期",
        path: ["appDateFrom"],
      });
    }
  };

export const searchStrategySchema = searchStrategyFieldsSchema.superRefine(validateStrategy);
export const patentSearchStrategySchema = workbenchFields.superRefine(validateStrategy);

/** 模型侧除了结构，还要保证分组恰好覆盖词表，不能夹入未选择的扩展词。 */
export const patentModelSearchStrategySchema =
  searchStrategySchema.superRefine((strategy, ctx) => {
    if (strategy.keywordExpression) return;
    if (!strategy.keywordGroups) return;
    const selected = new Set(
      strategy.keywords.map((term) => term.toLocaleLowerCase()),
    );
    const seen = new Set<string>();
    for (const [index, group] of strategy.keywordGroups.entries())
      for (const term of group.keywords) {
        const key = term.toLocaleLowerCase();
        if (!selected.has(key) || seen.has(key))
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "分组只能使用词表内的关键词，且每个词只能出现一次",
            path: ["keywordGroups", index],
          });
        seen.add(key);
      }
    if (strategy.keywords.some((term) => !seen.has(term.toLocaleLowerCase())))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "分组必须覆盖全部关键词，不得遗漏",
        path: ["keywordGroups"],
      });
  });

export const searchResumeSchema = z.object({
  decision: z.enum(["approve", "cancel"]),
  strategy: patentSearchStrategySchema.optional(),
});
