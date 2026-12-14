import { reportWorkflowContextSchema } from "../contracts";
import type { ReportTaskRecord } from "./task-service";

/** 仅使用当前用户已取得的任务及服务端审批快照，恢复旧报告缺失的状态。 */
export function featureQueryContext(task: ReportTaskRecord) {
  if (task.status !== "awaiting_approval" || task.pendingApproval?.kind !== "strategy") return undefined;
  const data = task.pendingApproval.data;
  const pending = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
  const parsed = reportWorkflowContextSchema.safeParse({
    ...pending, ...task.state, reportId: task.id,
    disclosure: task.state?.disclosure || pending.disclosure,
  });
  return parsed.success ? parsed.data : undefined;
}
