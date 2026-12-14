import { patentSearchStrategySchema, type SearchStrategy } from "../contracts/agent";

export const approvedSearchContextKey = "patent.confirmedSearch";

export type ApprovedSearch = {
  toolCallId: string;
  strategy: SearchStrategy;
  consumed: boolean;
};

export function createApprovedSearch(
  pending: unknown,
  editedStrategy?: unknown,
): ApprovedSearch {
  const value = pending as { toolCallId?: unknown; strategy?: unknown } | null;
  if (typeof value?.toolCallId !== "string" || !value.toolCallId) {
    throw new Error("待确认检索缺少工具调用编号");
  }
  return {
    toolCallId: value.toolCallId,
    strategy: patentSearchStrategySchema.parse(
      editedStrategy ?? value.strategy,
    ),
    consumed: false,
  };
}

export function consumeApprovedSearch(
  approval: ApprovedSearch | undefined,
  toolCallId?: string,
): SearchStrategy {
  if (!approval || approval.toolCallId !== toolCallId) {
    throw new Error("检索工具缺少匹配的用户确认，未执行查询");
  }
  if (approval.consumed) {
    throw new Error("本次确认已执行检索，请重新确认后再查询");
  }
  const strategy = patentSearchStrategySchema.parse(approval.strategy);
  approval.consumed = true;
  return strategy;
}
