import { z } from "zod";
import { MAX_FORMULA_KEYWORDS, normalizeKeywordGroups } from "@/modules/patent-search/domain/formula-builder";

export { MAX_FORMULA_KEYWORDS };

export const keywordInputSchema = z.string().max(2000, "输入内容过长，请精简关键词").transform(value => {
  const terms = value.split(/[,，、;；\r\n\t]+/u)
    .map(term => term.trim().replace(/^["“](.+)["”]$/u, "$1").replace(/\s+/gu, " ").trim());
  return normalizeKeywordGroups(terms).flatMap(group => group.keywords);
}).pipe(z.array(z.string().max(100, "每个关键词最多 100 字")
  .regex(/[\p{L}\p{N}]/u, "请输入包含文字或数字的关键词")
  .refine(term => !/["*]/u.test(term), "关键词中不能包含英文双引号或星号"))
  .min(1, "请至少输入一个关键词")
  .max(MAX_FORMULA_KEYWORDS, `每条检索式最多支持 ${MAX_FORMULA_KEYWORDS} 个关键词`));
