import { z } from "zod";
import type { RagResult } from "../../contracts/rag";

export interface QaEvidenceTurn {
  messageId: string;
  turnNumber: number | null;
  question: string;
  patents: Array<{
    id: string;
    number: number;
    docNumber: string;
    title: string;
  }>;
  sourceCount: number;
}

export function summarizeEvidenceTurn(
  messageId: string,
  turnNumber: number | null,
  result: RagResult,
): QaEvidenceTurn {
  return {
    messageId,
    turnNumber,
    question: (result.question || result.query || "").slice(0, 200),
    patents: (result.patents || [])
      .slice(0, 10)
      .map(({ id, number, docNumber, title }) => ({
        id,
        number,
        docNumber,
        title: title.slice(0, 150),
      })),
    sourceCount: result.sources.length,
  };
}

const optionalNumber = z.preprocess(
  (value) =>
    value === "" || value === null
      ? undefined
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : value,
  z.number().int().positive().optional(),
);
export const recallQaEvidenceSchema = z
  .object({
    action: z.enum(["list", "read"]),
    beforeTurn: optionalNumber,
    beforeMessageId: z.preprocess(
      (value) => (value === "" || value === null ? undefined : value),
      z.string().trim().min(1).max(200).optional(),
    ),
    turnNumber: optionalNumber,
    messageId: z.preprocess(
      (value) => (value === "" || value === null ? undefined : value),
      z.string().trim().min(1).max(200).optional(),
    ),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.action === "read" &&
      Number(value.turnNumber !== undefined) +
        Number(value.messageId !== undefined) !==
        1
    )
      ctx.addIssue({
        code: "custom",
        message: "读取历史证据时必须指定一个回答轮次或回答消息 ID",
      });
  });

export type QaEvidenceRecall = z.infer<typeof recallQaEvidenceSchema>;
