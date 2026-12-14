import { z } from "zod";
import { toJsonSchema } from "@langchain/core/utils/json_schema";

export const disclosureKeywordOutputSchema = z
  .object({
    keywords: z.array(
      z
        .object({
          term: z.string().describe("交底书中的原文术语，不翻译、不改写"),
          source: z.enum([
            "inventionName",
            "technicalSolution",
            "protectionPoints",
          ]),
          kind: z.enum([
            "OBJECT",
            "COMPONENT",
            "MATERIAL",
            "STRUCTURE",
            "EFFECT",
            "APPLICATION",
          ]),
        })
        .strict(),
    ),
  })
  .strict();

/** 在模型请求中指定结构，而非只在提示词中要求返回 JSON。 */
export function strictJsonFormat(schema: z.ZodTypeAny, name: string) {
  return {
    type: "json_schema" as const,
    json_schema: { name, strict: true, schema: toJsonSchema(schema) },
  };
}
