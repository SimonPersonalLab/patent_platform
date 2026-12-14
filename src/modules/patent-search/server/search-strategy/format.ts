import {
  patentModelSearchStrategySchema,
  searchStrategySchema,
  type SearchStrategy,
} from "../../contracts/agent";

type Repair = (
  raw: unknown,
  issues: unknown,
  attempt: number,
) => Promise<unknown>;

/** 先无损解析兼容格式；不合格时至多修复两次，任何结果都必须重新通过完整校验。 */
export async function validateModelSearchStrategy(
  raw: unknown,
  repair: Repair,
): Promise<SearchStrategy> {
  const initial = patentModelSearchStrategySchema.safeParse(raw);
  if (initial.success) return initial.data;
  let issues = initial.error.issues;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const candidate = await repair(raw, issues, attempt);
      if (
        !candidate ||
        typeof candidate !== "object" ||
        Array.isArray(candidate)
      )
        continue;
      const merged = { ...candidate } as Record<string, unknown>;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const source = raw as Record<string, unknown>;
        // 修复只改变格式：已有且有效的日期、词表、类型等不得被另一个模型改写。
        for (const [field, schema] of Object.entries(
          searchStrategySchema.innerType().shape,
        )) {
          if (field === "keywordGroups" || !Object.hasOwn(source, field))
            continue;
          const parsed = schema.safeParse(source[field]);
          if (parsed.success) merged[field] = parsed.data;
        }
        for (const field of [
          "dateFrom",
          "dateTo",
          "appDateFrom",
          "appDateTo",
          "kind",
          "applicant",
          "docNumber",
          "excludedKeywords",
          "keywordExpression",
        ])
          if (!Object.hasOwn(source, field)) delete merged[field];
      }
      const parsed = patentModelSearchStrategySchema.safeParse(merged);
      if (parsed.success) return parsed.data;
      issues = parsed.error.issues;
    } catch {
      /* 修复失败不能绕过校验或创建待确认策略。 */
    }
  }
  throw initial.error;
}
